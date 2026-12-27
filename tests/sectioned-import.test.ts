import test from "node:test";
import assert from "node:assert/strict";
import { readGoogleTraining } from "../lib/google/sheets";
import { parseTrainingSnapshot } from "../lib/import/template-parser";
import { snapshotFromGoogle } from "../lib/import/snapshot";

function fixture() {
  const cells: Record<string, string> = {
    C1: "PLANO DE TREINO", E4: "DIAS DE TREINO", E18: "AQUECIMENTO",
    E20: "Warm 1", E21: "Warm 2", E22: "Warm 3",
    E24: "DESAFIO", E28: "FORÇA", E34: "CORE", E38: "DESACELERAÇÃO",
    G25: "CARGA ATUAL", G29: "CARGA ATUAL",
    E26: "Challenge", F26: "3x5", G26: "12,5", H26: "Bar",
    E30: "One\nTwo\nThree", F30: "1\n2\n3", G30: "7", I30: "9", J30: "A\nB\nC",
    E32: "Four\nFive\nSix", F32: "4\n5\n6", H32: "8", J32: "D\nE\nF",
    E36: "Left\nRight", F36: "10s\n15s", G36: "Mat",
    E40: "Relax", F40: "10 min", G40: "Floor",
  };
  for (const [row, gear, video] of [[25,"H","I"],[29,"J","K"],[35,"G","H"],[39,"G","H"]] as const) {
    cells["E"+row] = "EXERCÍCIOS";
    cells["F"+row] = row === 39 ? "DURAÇÃO" : "REPETIÇÕES";
    cells[gear+row] = "EQUIPAMENTO";
    cells[video+row] = "VÍDEO REFERÊNCIA";
  }
  const videos = ["G20","G21","G22","I26","K30","M30","K32","L32","M32","H36","I36","H40"];
  const rowData = Array.from({length: 40}, (_, r) => ({ values: Array.from("ABCDEFGHIJKLM", col => {
    const ref = col + (r+1);
    if (r >= 4 && r < 16 && col === "D") return {formattedValue: String(r-3)};
    if (r >= 4 && r < 16 && col === "E") return {effectiveFormat:{numberFormat:{pattern:"dd/mm"}}};
    return { formattedValue: cells[ref], hyperlink: videos.includes(ref) ? "https://example.org/"+ref : undefined };
  }) }));
  return { sheets: [{properties:{title:"TREINO A", sheetId:1}, data:[{rowData}]}] };
}

test("sectioned Google import keeps empty positions and limits write targets to load columns", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json(fixture()));
  const {imported} = await readGoogleTraining("a".repeat(44), "synthetic");
  const exercises = imported.workouts[0].blocks.filter(b => b.kind === "exercise");
  assert.equal(exercises.length, 13);
  assert.deepEqual(exercises.map(b=>b.loadSource?.cell).filter(Boolean), ["G26","G30","H30","I30","G32","H32","I32"]);
  assert.deepEqual(exercises.slice(3).map(b=>b.defaultLoad ?? ""), ["12.5","7","","9","","8","","","",""]);
  assert.deepEqual(exercises.slice(3).map(b=>b.equipment), ["Bar","A","B","C","D","E","F","Mat","Mat","Floor"]);
  assert.deepEqual(exercises.map(b=>b.videoUrl?.split("/").pop()), ["G20","G21","G22","I26","K30",undefined,"M30","K32","L32","M32","H36","I36","H40"]);
  assert.equal(exercises.at(-1)?.prescription, "10 min");
  assert.deepEqual(imported.warnings.map(w=>w.code).sort(), ["missing-video","shared-equipment","uncertain-load"]);
});

test("misaligned section headers cannot authorize load mappings", () => {
  const snapshot = snapshotFromGoogle(fixture());
  delete snapshot.sheets[0].cells.J29;
  assert.throws(() => parseTrainingSnapshot(snapshot, {kind:"excel",template:"",filename:"test",mode:"copy",mappings:{}}, "Test"), /equipment\/video/i);
});
