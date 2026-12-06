// Run with: node --test tests/
// Each case is a pattern found in the app's content that browser voices misread.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';

const ctx = {};
vm.runInNewContext(readFileSync(new URL('../public/speech.js', import.meta.url), 'utf8'), ctx);
const { speechText } = ctx;

const cases = [
  ['Keep Hct <0·45 (1A)', 'Keep haematocrit less than 0 point 4 5 (1A)'],
  ['Hct >0·56 to 0·50–0·52', 'haematocrit more than 0 point 5 6 to 0 point 5 0 to 0 point 5 2'],
  ['platelets >1500 × 10⁹/L', 'platelets more than 1500 times 10 to the 9 per litre'],
  ['2 × 10⁶ CD34+ cells/kg', '2 times 10 to the 6 CD34 positive cells per kilogram'],
  ['G-CSF 10 µg/kg/day for 4 days', 'G-CSF 10 micrograms per kilogram per day for 4 days'],
  ['LDL <2.6 mmol/L', 'LDL less than 2 point 6 millimoles per litre'],
  ['fibrinogen above 1.0 g/L', 'fibrinogen above 1 point 0 grams per litre'],
  ['FFP 10–20 mL/kg/h', 'FFP 10 to 20 millilitres per kilogram per hour'],
  ['3000 mg/m² is standard', '3000 milligrams per square metre is standard'],
  ['CD34+ <15/µL', 'CD34 positive less than 15 per microlitre'],
  ['rise of 1–2 °C to ≥38 °C', 'rise of 1 to 2 degrees to at least 38 degrees'],
  ['0.5 mL of 1:1000 (500 µg)', '0 point 5 millilitres of 1 in 1000 (500 micrograms)'],
  ['systolic fall ≥30 mmHg', 'systolic fall at least 30 millimetres of mercury'],
  ['PaO2 <7·3 kPa', 'PaO2 less than 7 point 3 kilopascals'],
  ['ISO 15189:2022 accredited', 'ISO 15189, 2022 accredited'],
  ['CD34−/HLA-DR− blasts', 'CD34 negative or HLA-DR negative blasts'],
  ['del(5q) or −7', 'del(5q) or minus 7'],
  ['interferon-α', 'interferon- alpha'],
  ['e.g. enoxaparin 40 mg bd', 'for example enoxaparin 40 milligrams twice daily'],
  ['Robinson 2017 · PDF p.5', 'Robinson 2017, PDF p.5'],
  ['Line one\n• first\n• second', 'Line one. first. second'],
  ['IM adrenaline → repeat', 'intramuscular adrenaline, then repeat'],
  ['ASFA Category IV', 'ASFA Category IV'],
  ['thresholds (5, 10, 15, 20 per µL)', 'thresholds (5, 10, 15, 20 per microlitre)'],
  ['~2/3 of cases; 1/3 ALL', 'about two thirds of cases; one third ALL'],
  ['oxytocin 20 iu/500 ml over 4 h', 'oxytocin 20 units in 500 millilitres over 4 hours'],
  ['5 × 10⁶ CD34+/kg', '5 times 10 to the 6 CD34 positive per kilogram'],
  ['midostaurin 50 mg bd d8 to 21', 'midostaurin 50 milligrams twice daily day 8 to 21'],
  ['Repeat every 5 min if needed', 'Repeat every 5 minutes if needed'],
  ['7 + 3 induction', '7 plus 3 induction'],
  ['>90% / >95%', 'more than 90% or more than 95%'],
  ['³²P and busulfan', 'phosphorus 32 and busulfan'],
];

for (const [input, expected] of cases) {
  test(`speechText: ${input.replace(/\n/g, ' ')}`, () => assert.equal(speechText(input), expected));
}

// Every symbol that occurs in the content must be turned into words.
test('no unspoken symbols remain anywhere in the content', () => {
  const texts = [];
  const walk = x => {
    if (typeof x === 'string') texts.push(x);
    else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) if (!['id', 'url', 'pdf'].includes(k)) walk(v);
  };
  const dir = new URL('../content/papers/', import.meta.url);
  for (const f of readdirSync(dir)) walk(JSON.parse(readFileSync(new URL(f, dir), 'utf8')));
  for (const f of ['flashcards.json', 'questions.json']) walk(JSON.parse(readFileSync(new URL('../content/' + f, import.meta.url), 'utf8')));
  const leftovers = new Map();
  for (const t of texts) {
    for (const ch of speechText(t)) {
      if (/[·×≥≤<>→–—•⁰¹²³⁴⁵⁶⁷⁸⁹⁻₀-₉°µμ−±≈αβγδΔκλ]/.test(ch)) leftovers.set(ch, t.slice(0, 80));
    }
    if (/\d\/[LlµμmkgdU]/.test(speechText(t))) leftovers.set('unit slash', speechText(t).match(/.{0,20}\d\/[LlµμmkgdU].{0,10}/)[0]);
  }
  assert.deepEqual([...leftovers], []);
});
