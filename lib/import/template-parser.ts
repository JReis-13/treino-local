import { isLocalDate } from "@/lib/dates";
import { cell, display, serialToDate, type SourceCell, type SourceSheet, type SourceSnapshot } from "@/lib/import/snapshot";
import type { CompletionMapping, ImportedTraining, ImportWarning, InstructionBlock, TrainingSource, TrainingWorkout } from "@/types/training";
import { normalizeLoad } from "@/lib/training/loads";
import { noteIdentity } from "@/lib/training/annotation-notes";
import { layoutGuidance } from "@/lib/import/validation";

const lines = (value: string): string[] => value.split(/\r?\n/).map((line) => line.trim().replace(/\s+/g, " ")).filter(Boolean);
const simple = (value: string): string => value.trim().replace(/\s+/g, " ").toLowerCase();
const warn = (warnings: ImportWarning[], code: string, message: string, location: string, severity: ImportWarning["severity"] = "warning") =>
  warnings.push({ code, message, location, severity });

type TemplateVariant = "jonatha-v1" | "milena-v1" | "milena-v2";

const sectionRows = [
  { row: 26, section: "Challenge", equipment: "H", videos: ["I"], capacity: 1 },
  { row: 30, section: "Strength", equipment: "J", videos: ["K", "L", "M"], capacity: 3 },
  { row: 32, section: "Strength", equipment: "J", videos: ["K", "L", "M"], capacity: 3 },
  { row: 36, section: "Core", equipment: "G", videos: ["H", "I", "J"], capacity: 3 },
  { row: 40, section: "Cool-down", equipment: "G", videos: ["H"], capacity: 1 },
];

function sectionLayout(sheet: SourceSheet) {
  const headers = [
    [25, "desafio", "H", "I"], [29, "força", "J", "K"],
    [35, "core", "G", "H"], [39, "desaceleração", "G", "H"],
  ] as const;
  return headers.every(([row, title, equipment, video]) =>
    simple(display(sheet, `E${row - 1}`)).includes(title) &&
    simple(display(sheet, `E${row}`)) === "exercícios" &&
    simple(display(sheet, `F${row}`)) === (row === 39 ? "duração" : "repetições") &&
    (equipment === "G" || simple(display(sheet, `G${row}`)) === "carga atual") &&
    simple(display(sheet, equipment + row)) === "equipamento" &&
    /v[ií]deo/.test(simple(display(sheet, video + row))));
}

function variantFor(sheet: SourceSheet): TemplateVariant {
  if (sectionLayout(sheet)) return "milena-v2";
  const equipmentI = simple(display(sheet, "I25")).includes("equipamento");
  const equipmentJ = simple(display(sheet, "J25")).includes("equipamento");
  if (equipmentI && !equipmentJ && /v[ií]deo/.test(simple(display(sheet, "J25")))) return "jonatha-v1";
  if (equipmentJ && /v[ií]deo/.test(simple(display(sheet, "K25")))) return "milena-v1";
  throw new Error(`${sheet.name}: equipment/video headers do not match a supported workbook layout.`);
}

function sourceDate(value: SourceCell | undefined): string | undefined {
  if (!value?.raw) return undefined;
  if (value.rawType === "n" || value.rawType === "") {
    const serial = Number(value.raw);
    if (!Number.isInteger(serial) || serial < 1) throw new Error(`Invalid completion date at ${value.ref}.`);
    return serialToDate(serial);
  }
  if (isLocalDate(value.raw)) return value.raw;
  throw new Error(`Completion date at ${value.ref} is not a valid date.`);
}

function completionGrid(sheet: SourceSheet, workoutId: string, warnings: ImportWarning[]) {
  const slots: string[] = [];
  const ordinals: string[] = [];
  const history: ImportedTraining["legacyCompletions"] = [];
  const rir: number[] = [];
  try {
    for (let row = 5; row <= 16; row++) {
      const ordinal = display(sheet, `D${row}`);
      if (!ordinal.startsWith(String(row - 4))) throw new Error(`completion ordinal D${row} changed`);
      const slot = `E${row}`;
      const dateCell = cell(sheet, slot);
      if (!dateCell || !/d/i.test(dateCell.numberFormat ?? "")) throw new Error(`date slot ${slot} is not identifiable`);
      slots.push(slot); ordinals.push(`D${row}`);
      const date = sourceDate(dateCell);
      if (date) {
        const calories = display(sheet, `F${row}`).trim();
        history.push({ id: `${workoutId}:${slot}:${date}`, workoutId, date, sourceSlot: slot, calories: calories || undefined });
      }
      const rirCell = display(sheet, `G${row}`).trim();
      if (rirCell && Number.isFinite(Number(rirCell))) rir.push(Number(rirCell));
    }
  } catch (error) {
    warn(warnings, "completion-grid", `Workout is usable locally, but source completion slots are uncertain: ${error instanceof Error ? error.message : "invalid grid"}.`, sheet.name, "syncBlocker");
    return { mapping: undefined, history: [] as typeof history, rir };
  }
  if (rir.length && rir.length !== 12) warn(warnings, "partial-rir", "RIR progression is incomplete; it is shown only as source context.", sheet.name, "info");
  return { mapping: { sheetName: sheet.name, sheetId: sheet.sheetId, slots, ordinalCells: ordinals } satisfies CompletionMapping, history, rir };
}

function loadValues(sheet: SourceSheet, row: number, count: number, warnings: ImportWarning[], variant: TemplateVariant):
  Array<{ value?: string; source?: { cell: string; part?: number; parts?: number } }> {
  const columns = variant === "jonatha-v1" ? ["G", "H"] :
    variant === "milena-v2" && row === 26 ? ["G"] : ["G", "H", "I"];
  const values = columns.map((col) => cell(sheet, `${col}${row}`));
  const used = values.map((value) => {
    if (!value) return undefined;
    if (value.formula && !value.raw.trim()) {
      warn(warnings, "load-formula-no-cache", "A load formula has no cached result; review this load in the source.", `${sheet.name}!${value.ref}`);
      return undefined;
    }
    const rawNumber = Number(value.raw);
    const numeric = value.raw.trim() && (value.rawType === "n" || value.rawType === "") && Number.isFinite(rawNumber);
    const dateLike = /[dmy]/i.test(value.numberFormat ?? "");
    // Excel can auto-convert a typed decimal into a serial date (e.g. 7.5 -> 46149).
    // A genuinely numeric load with an accidental date style must retain its raw value.
    const text = numeric && dateLike && rawNumber >= 0 && rawNumber < 1000 ? value.raw : value.displayed;
    if (numeric && dateLike && value.raw !== value.displayed)
      warn(warnings, "formatted-load", "A date-like cell format changed a load's display; verify the plan value.", `${sheet.name}!${value.ref}`);
    return text.trim() ? normalizeLoad(text) : undefined;
  });
  if (count === 1) {
    const present = used.flatMap((value, index) => value ? [index] : []);
    if (present.length > 1) {
      warn(warnings, "uncertain-load", "More than one load is shown for one exercise; no load was guessed.", `${sheet.name}!G${row}:H${row}`);
      return [{}];
    }
    const index = present[0] ?? 0;
    return [{ value: used[index], source: { cell: `${columns[index]}${row}` } }];
  }
  if (variant === "jonatha-v1") {
    const [first, second] = used;
    if (count === 2 && first && second && !first.includes("/") && !second.includes("/"))
      return [{ value: first, source: { cell: `G${row}` } }, { value: second, source: { cell: `H${row}` } }];
    if (!first && second) {
      const pieces = second.split("/");
      if (pieces.length === count) return pieces.map((value, part) => ({
        value: value.trim() === "?" ? undefined : normalizeLoad(value), source: { cell: `H${row}`, part, parts: count },
      }));
    }
    if (first || second) warn(warnings, "uncertain-load", "Grouped loads do not identify every exercise; no load was guessed.", `${sheet.name}!G${row}:H${row}`);
    return Array.from({ length: count }, () => ({}));
  }
  if (used.filter(Boolean).length === 1 && count > 1)
    warn(warnings, "uncertain-load", "One load is shown for a multi-exercise group; its assignment needs review.", `${sheet.name}!G${row}:I${row}`);
  return Array.from({ length: count }, (_, index) => ({ value: used[index], source: { cell: `${["G", "H", "I"][index]}${row}` } }));
}

function structuredWorkout(sheet: SourceSheet, id: string, warnings: ImportWarning[], rir: number[], variant: TemplateVariant): TrainingWorkout {
  const sectioned = variant === "milena-v2";
  if (!simple(display(sheet, "E18")).includes("aquecimento") || (!sectioned && !simple(display(sheet, "E24")).includes("força"))) {
    throw new Error(`${sheet.name}: supported warm-up/strength markers were not found.`);
  }
  const blocks: TrainingWorkout["blocks"] = [];
  for (let row = 20; row <= 22; row++) {
    const name = display(sheet, `E${row}`).trim();
    if (!name) throw new Error(`${sheet.name}: missing warm-up exercise at E${row}.`);
    blocks.push({ kind: "exercise", id: `${id}-warmup-${row}`, section: "Warm-up", name,
      prescription: display(sheet, `F${row}`).trim(), videoUrl: cell(sheet, `G${row}`)?.hyperlink, sourceCell: `E${row}` });
  }
  const rows = sectioned ? sectionRows.map(item => item.row) : variant === "jonatha-v1" ? [26, 28, 30, 32,
    ...(display(sheet, "E34").trim() && display(sheet, "F34").trim() ? [34] : [])] : [26, 28, 30, 32, 33];
  for (const row of rows) {
    const raw = lines(display(sheet, `E${row}`));
    const layout = sectioned ? sectionRows.find(item => item.row === row) : undefined;
    if (layout && (!raw.length || raw.length > layout.capacity || (layout.section === "Strength" && raw.length !== 3)))
      throw new Error(`${sheet.name}!E${row}: unexpected exercise count for this section.`);
    if (raw.length === 0) continue;
    const challenge = variant === "milena-v1" && row === 33 && /desafio/i.test(raw[0]);
    if (row === 33 && !challenge) {
      warn(warnings, "unclassified-row", "A row after the strength groups was retained as a note rather than guessed as an exercise.", `${sheet.name}!E33`, "info");
      blocks.push({ kind: "instruction", id: `${id}-note-33`, section: "Notes", heading: "Training note", text: display(sheet, "E33"), sourceCell: "E33" });
      continue;
    }
    const names = challenge ? raw.slice(1) : raw;
    if (!names.length || names.length > 3) throw new Error(`${sheet.name}!E${row}: unsupported exercise group.`);
    const prescriptions = lines(display(sheet, `F${row}`));
    const equipmentCol = layout?.equipment ?? (variant === "jonatha-v1" ? "I" : "J");
    const equipment = lines(display(sheet, `${equipmentCol}${row}`));
    const slots = (layout?.videos ?? (variant === "jonatha-v1" ? ["J", "K"] : ["K", "L", "M"])).map(col => cell(sheet, col + row)?.hyperlink);
    const links = layout ? slots : slots.filter(Boolean);
    const loads = layout?.equipment === "G" ? [] : loadValues(sheet, row, names.length, warnings, variant);
    if (prescriptions.length === 1 && names.length > 1) warn(warnings, "shared-prescription", "One prescription appears to apply to multiple exercises.", `${sheet.name}!F${row}`);
    if (prescriptions.length !== 1 && prescriptions.length !== names.length) warn(warnings, "prescription-count", "Prescription lines do not match exercise names; review the displayed workout before use.", `${sheet.name}!F${row}`, "warning");
    if (equipment.length === 1 && names.length > 1) warn(warnings, "shared-equipment", "One equipment entry may apply to the whole group.", `${sheet.name}!${equipmentCol}${row}`, "info");
    if (equipment.length > 1 && equipment.length !== names.length) warn(warnings, "equipment-count", "Equipment lines do not match exercise names.", `${sheet.name}!${row}`);
    if (names.some((_, index) => !links[index])) warn(warnings, "missing-video", "Fewer video links than exercises; verify this group.", `${sheet.name}!${row}`, "warning");
    if (links.slice(names.length).some(Boolean)) warn(warnings, "extra-video", "More video links than exercises; additional reference links were not assigned.", `${sheet.name}!${row}`);
    const section = layout?.section ?? (challenge ? "Challenge" : "Strength");
    names.forEach((name, index) => blocks.push({ kind: "exercise", id: `${id}-${section.toLowerCase()}-${row}-${index + 1}`,
      section, name, prescription: prescriptions[index] ?? prescriptions[0] ?? "",
      equipment: equipment[index] ?? (equipment.length === 1 && (variant !== "jonatha-v1" || equipment[0] === "Polia") ? equipment[0] : undefined), defaultLoad: loads[index]?.value,
      loadSource: loads[index]?.source,
      videoUrl: links[index], groupId: names.length > 1 ? `${id}-group-${row}` : undefined, sourceCell: `E${row}` }));
  }
  for (let row = sectioned ? 41 : 34; row <= (variant === "jonatha-v1" ? 34 : 45); row++) {
    if (variant === "jonatha-v1" && row === 34 && display(sheet, "F34").trim()) continue;
    const note = display(sheet, `E${row}`).trim();
    if (note) blocks.push({ kind: "instruction", id: `${id}-note-${row}`, section: "Notes", heading: "Training note", text: note, sourceCell: `E${row}` });
  }
  return { id, title: id === "Cardio" ? "Workout Cardio" : `Workout ${id}`, description: display(sheet, "B5").trim(),
    duration: display(sheet, "B7").trim(), restNote: display(sheet, "B9").trim(), rirByOccurrence: rir, blocks };
}

function instructionWorkout(sheet: SourceSheet, id: string): TrainingWorkout {
  const blocks: InstructionBlock[] = [];
  for (const row of [18, 20, 22]) {
    const raw = display(sheet, `E${row}`).trim();
    if (!raw) continue;
    const [heading, ...rest] = raw.split(/\r?\n/);
    blocks.push({ kind: "instruction", id: `${id}-instruction-${row}`, section: "Cardio plan", heading: heading.trim(),
      text: rest.join("\n").trim(), sourceCell: `E${row}` });
  }
  if (blocks.length === 0) throw new Error(`${sheet.name}: no supported instruction blocks were found.`);
  return { id, title: "Workout Cardio", description: display(sheet, "B5").trim(), duration: display(sheet, "B7").trim(),
    restNote: display(sheet, "B9").trim(), blocks };
}

function fingerprint(input: unknown): string {
  const text = JSON.stringify(input); let hash = 2166136261;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function parseTrainingSnapshot(snapshot: SourceSnapshot, source: TrainingSource, name: string): ImportedTraining {
  const sheets = snapshot.sheets.filter((sheet) => /^TREINO\s/i.test(sheet.name));
  if (!sheets.length || sheets.length > 8) throw new Error(`This spreadsheet format is not a supported workout template. ${layoutGuidance(snapshot)}`);
  const warnings: ImportWarning[] = [];
  const workouts: TrainingWorkout[] = [];
  const legacyCompletions: ImportedTraining["legacyCompletions"] = [];
  const mappings: Record<string, CompletionMapping> = {};
  let template: TemplateVariant | undefined;
  for (const sheet of sheets) {
    if (!simple(display(sheet, "C1")).includes("plano de treino") || !simple(display(sheet, "E4")).includes("dias de treino")) {
      throw new Error(`Workbook markers do not match the supported template family. ${layoutGuidance(snapshot)}`);
    }
    const id = sheet.name.replace(/^TREINO\s+/i, "").trim();
    if (!id || workouts.some((workout) => workout.id === id)) throw new Error(`Duplicate or missing workout name: ${sheet.name}.`);
    const isInstruction = !simple(display(sheet, "E18")).includes("aquecimento") && /semana/i.test(display(sheet, "E18"));
    let variant: TemplateVariant;
    try { variant = isInstruction ? template ?? "milena-v1" : variantFor(sheet); }
    catch { throw new Error(`Equipment/video headers do not match a supported workbook layout. ${layoutGuidance(snapshot)}`); }
    if (!isInstruction) {
      if (template && template !== variant) throw new Error("Workout sheets use incompatible known layouts.");
      template = variant;
    }
    const grid = completionGrid(sheet, id, warnings);
    if (grid.mapping) mappings[id] = grid.mapping;
    legacyCompletions.push(...grid.history);
    try {
      workouts.push(isInstruction ? instructionWorkout(sheet, id) : structuredWorkout(sheet, id, warnings, grid.rir, variant));
    } catch (error) {
      warn(warnings, "workout-content", error instanceof Error ? error.message : "Workout content could not be identified.", sheet.name, "activationBlocker");
    }
  }
  if (!workouts.length) throw new Error(`No usable workouts were found. ${layoutGuidance(snapshot)}`);
  const excelAnnotations=snapshot.sheets.flatMap(sheet=>sheet.annotations??[]);
  for(const sheet of snapshot.sheets) {
    for(const issue of new Set(sheet.annotationIssues??[])) warn(warnings,issue,"Some Excel annotation metadata could not be read. Original workbook parts are preserved; review the comments in Excel.",sheet.name);
    const workout=workouts.find(w=>w.id===sheet.name.replace(/^TREINO\s+/i,"").trim());
    for(const annotation of sheet.annotations??[]) {
      const row=annotation.cell.match(/\d+$/)?.[0],col=annotation.cell.replace(/\d+$/,"");
      const rowBlocks=workout?.blocks.filter(b=>b.kind==="exercise"&&b.sourceCell===`E${row}`)??[];
      const layout = template === "milena-v2" ? sectionRows.find(item => item.row === Number(row)) : undefined;
      const equipment= layout?.equipment ?? (simple(display(sheet,"I25")).includes("equipamento")?"I":"J");
      const videos=layout?.videos ?? (equipment==="I"?["J","K"]:["K","L","M"]);
      const matched=workout?.blocks.filter(b=>b.kind==="exercise"&&(b.sourceCell===annotation.cell||b.loadSource?.cell===annotation.cell||
        (b.sourceCell===`E${row}`&&(["F",equipment].includes(col)||rowBlocks[videos.indexOf(col)]===b))));
      if(!matched?.length) {warn(warnings,"annotation-unassigned","An Excel comment does not map uniquely to an exercise field; it remains preserved in the workbook.",`${sheet.name}!${annotation.cell}`,"info");continue;}
      for(const block of matched) if(block.kind==="exercise") block.sourceNotes=[...(block.sourceNotes??[]),{...annotation,shared:matched.length>1}];
    }
  }
  const nextSource = source.kind === "builtin" ? source : { ...source, template: template ?? "milena-v1", mappings };
  const noteContributions = snapshot.sheets.flatMap(sheet => sheet.noteContributions ?? []).filter(note => {
    const workout = workouts.find(item => mappings[item.id]?.sheetName === note.sheet);
    const matches = workout?.blocks.filter(block => block.kind === "exercise" && noteIdentity(block) === note.identity);
    if (matches?.length === 1 && matches[0].sourceCell === note.cell) return true;
    warn(warnings, "annotation-note-mapping", "A personal comment no longer matches its original exercise. It remains in Excel. Review the workbook before moving or importing that note.", `${note.sheet}!${note.cell}`);
    return false;
  });
  const legacyWorkouts = workouts.map((workout) => ({ ...workout, blocks: workout.blocks.map((block) => {
    if (block.kind !== "exercise") return block;
    const { loadSource: _loadSource, sourceNotes: _sourceNotes, ...legacy } = block;
    void _sourceNotes;
    void _loadSource;
    return legacy;
  }) }));
  const structureWorkouts = workouts.map((workout) => ({ ...workout, blocks: workout.blocks.map((block) => {
    if (block.kind !== "exercise") return block;
    const { defaultLoad: _defaultLoad, sourceNotes: _sourceNotes, ...structure } = block;
    void _sourceNotes;
    void _defaultLoad;
    return structure;
  }) }));
  const sourceFingerprint=fingerprint({ workouts: structureWorkouts, mappings });
  for(const annotation of excelAnnotations)annotation.workbookId??=sourceFingerprint;
  for(const workout of workouts)for(const b of workout.blocks)if(b.kind==="exercise")for(const annotation of b.sourceNotes??[])annotation.workbookId??=sourceFingerprint;
  return { name, source: nextSource, sourceFingerprint,
    legacyFingerprint: fingerprint({ workouts: legacyWorkouts, mappings }), workouts, warnings, legacyCompletions,
    ...(excelAnnotations.length?{excelAnnotations}:{}),
    ...(noteContributions.length ? { noteContributions } : {}) };
}
