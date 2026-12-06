// speech.js: turns on-screen study text into words a speech engine reads correctly.
//
// Browser voices read symbols unpredictably: "0·45" can come out as "zero forty-five"
// (losing the decimal point), "10⁹/L" as "ten nine slash L", and "1–2 °C" as "one two".
// Every audio track (topics, flashcards, questions) passes through speechText() before
// it is spoken. When a new symbol or unit turns up in the content, add a rule here and
// a case to tests/speech.test.mjs.
(function (root) {
  'use strict';

  const SUPERSCRIPT = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': 'minus ' };
  const SUBSCRIPT = { '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9' };
  const GREEK = { 'α': 'alpha', 'β': 'beta', 'γ': 'gamma', 'δ': 'delta', 'Δ': 'delta', 'κ': 'kappa', 'λ': 'lambda' };

  // Unit words: [numerator (plural), denominator (singular)].
  const UNITS = {
    'L': ['litres', 'litre'], 'l': ['litres', 'litre'], 'dL': ['decilitres', 'decilitre'],
    'mL': ['millilitres', 'millilitre'], 'ml': ['millilitres', 'millilitre'],
    'µL': ['microlitres', 'microlitre'], 'μL': ['microlitres', 'microlitre'],
    'g': ['grams', 'gram'], 'mg': ['milligrams', 'milligram'], 'µg': ['micrograms', 'microgram'],
    'μg': ['micrograms', 'microgram'], 'ng': ['nanograms', 'nanogram'], 'kg': ['kilograms', 'kilogram'],
    'mol': ['moles', 'mole'], 'mmol': ['millimoles', 'millimole'], 'µmol': ['micromoles', 'micromole'],
    'μmol': ['micromoles', 'micromole'], 'IU': ['units', 'unit'], 'iu': ['units', 'unit'],
    'U': ['units', 'unit'], 'BU': ['Bethesda units', 'Bethesda unit'],
    'h': ['hours', 'hour'], 'hr': ['hours', 'hour'], 'min': ['minutes', 'minute'],
    'day': ['days', 'day'], 'week': ['weeks', 'week'], 'm2': ['square metres', 'square metre'],
    'kPa': ['kilopascals', 'kilopascal'], 'mmHg': ['millimetres of mercury', 'millimetre of mercury']
  };
  const UNIT_RE = '(?:mmHg|kPa|mmol|µmol|μmol|mol|dL|mL|ml|µL|μL|L|l|mg|µg|μg|ng|kg|g|IU|iu|BU|U)';
  const DENOM_RE = '(?:mmol|µmol|μmol|mol|dL|mL|ml|µL|μL|L|l|mg|µg|μg|ng|kg|g|IU|U|m2|day|week|min|hr|h|\\d+(?:\\.\\d+)?\\s?(?:m2|h|hours?|days?|mL|L))';

  function unitPhrase(num, parts) {
    const [head, ...rest] = parts;
    const words = [(UNITS[head] || [head])[0]];
    rest.forEach(p => {
      const m = /^(\d+(?:\.\d+)?)\s?(.*)$/.exec(p);
      if (m) words.push(`per ${m[1]} ${(UNITS[m[2]] || [m[2]])[0] || ''}`.trim());
      else words.push('per ' + (UNITS[p] || [p, p])[1]);
    });
    return `${num} ${words.join(' ')}`;
  }

  function speechText(input) {
    let s = String(input || '');

    // Formatting that is visual only.
    s = s.replace(/\*\*/g, '').replace(/\s*\n\s*•\s*/g, '. ').replace(/•/g, '').replace(/\s*\n+\s*/g, '. ');

    // Numbers. Decimal middle dot (0·45) and decimal point stay a decimal; any other middle dot is a separator.
    // Fractions and approximations: "~2/3" → "about two thirds".
    const FRACTIONS = { '1/2': 'a half', '1/3': 'one third', '2/3': 'two thirds', '1/4': 'one quarter', '3/4': 'three quarters', '1/5': 'one fifth' };
    s = s.replace(/\b([123])\/([2345])\b(?!\s?(?:mL|ml|L|kg|day))/g, (m) => FRACTIONS[m] || m).replace(/~\s?/g, 'about ');
    // Dilutions written as "20 iu/500 ml" → "20 units in 500 millilitres".
    s = s.replace(/(\d)\s?(?:iu|IU|U)\/(\d+)\s?(?:ml|mL)\b/g, '$1 units in $2 millilitres');
    // Decimals are spoken as words ("0 point 4 5"): the player splits text at full stops, which would
    // otherwise cut "0.45" into "0." and "45" and lose the decimal point.
    s = s.replace(/(\d)\s?[·.]\s?(\d+)/g, (_, a, b) => `${a} point ${b.split('').join(' ')}`).replace(/\s*·\s*/g, ', ');
    s = s.replace(/³²P/g, 'phosphorus 32');
    // Powers: 10⁹ → "10 to the 9"; m² → m2 (handled as a unit); R² → R squared.
    s = s.replace(/10([⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (_, e) => '10 to the ' + e.replace(/./g, c => SUPERSCRIPT[c]));
    s = s.replace(/m²/g, 'm2').replace(/([A-Za-z])²/g, '$1 squared').replace(/([A-Za-z])³/g, '$1 cubed');
    s = s.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻]/g, c => SUPERSCRIPT[c]).replace(/[₀-₉]/g, c => SUBSCRIPT[c]);
    s = s.replace(/\s*×\s*/g, ' times ');

    // Units after a number: "10 µg/kg/day", "2.6 mmol/L", "3 mg/m2/day", "10 to the 9/L".
    const unitRe = new RegExp(`(\\d|the \\d+)\\s?(${UNIT_RE})((?:\\/${DENOM_RE})+)(?![A-Za-z])`, 'g');
    s = s.replace(unitRe, (_, num, head, tail) => unitPhrase(num, [head, ...tail.split('/').slice(1)]));
    s = s.replace(/(\d+ to the \d+)\/(L|l|kg|µL|μL)\b/g, (_, n, u) => `${n} per ${UNITS[u][1]}`);
    // A bare unit after a slash is "per": "50/µL", "cells/kg".
    s = s.replace(/([A-Za-z0-9][+−]?)\s?\/(µL|μL|kg|dL|mL|L|day|week|h|min|m2)(?![A-Za-z])/g, (_, a, u) => `${a} per ${UNITS[u][1]}`);
    s = s.replace(/(\d)\s?°C/g, '$1 degrees').replace(/°C/g, 'degrees').replace(/°/g, ' degrees');
    s = s.replace(/(\d)\s?(µg|μg)\b/g, '$1 micrograms').replace(/(\d)\s?mmHg\b/g, '$1 millimetres of mercury')
      .replace(/(\d)\s?kPa\b/g, '$1 kilopascals').replace(/(\d)\s?(µL|μL)\b/g, '$1 microlitres')
      .replace(/per [µμ]L\b/g, 'per microlitre').replace(/[µμ]L\b/g, 'microlitres').replace(/[µμ]g\b/g, 'micrograms').replace(/[µμ]mol\b/g, 'micromoles').replace(/[µμ]/g, 'micro');

    // Ranges and ratios. "1–2" → "1 to 2"; "1:1000" (a dilution) → "1 in 1000"; ISO 15189:2022 → "15189, 2022".
    s = s.replace(/(\d)\s*[–—]\s*(?=[\d<>≥≤])/g, '$1 to ').replace(/\s*[–—]\s*/g, ', ');
    s = s.replace(/\b(\d{4,5}):(\d{4})\b/g, '$1, $2').replace(/\b1:(\d+)\b/g, '1 in $1');

    // Comparisons and arrows.
    s = s.replace(/≥/g, ' at least ').replace(/≤/g, ' at most ').replace(/≈/g, ' about ')
      .replace(/±/g, ' plus or minus ').replace(/→/g, ', then ').replace(/</g, ' less than ').replace(/>/g, ' more than ');

    // Signs on markers and numbers: CD34− → "CD34 negative", MPO+ → "MPO positive", −5 → "minus 5".
    s = s.replace(/−(?=\d)/g, 'minus ').replace(/([A-Za-z0-9])[−-](?=[\s,;:/).]|$)/g, '$1 negative')
      .replace(/([A-Za-z0-9])\+(?=[\s,;:/).]|$)/g, '$1 positive').replace(/−/g, ' minus ');

    // Greek letters and abbreviations the voices mispronounce or spell out.
    s = s.replace(/[αβγδΔκλ]/g, c => ' ' + GREEK[c] + ' ');
    s = s.replace(/\be\.g\./g, 'for example').replace(/\bi\.e\./g, 'that is').replace(/\bvs\.?(?=\s)/g, 'versus')
      .replace(/\bHct\b/g, 'haematocrit').replace(/\bHb\b(?![A-Z])/g, 'haemoglobin')
      .replace(/\bbd\b/g, 'twice daily').replace(/\bod\b/g, 'once daily').replace(/\bIM\b/g, 'intramuscular')
      .replace(/\band\/or\b/g, 'and or').replace(/([A-Za-z0-9])\/(?=[A-Za-z])/g, '$1 or ');

    // A single unit after a number: "50 mg", "500 ml", "over 4 h".
    const SINGLE = { mg: 'milligrams', ml: 'millilitres', mL: 'millilitres', kg: 'kilograms', g: 'grams', L: 'litres', dL: 'decilitres', IU: 'units', iu: 'units', U: 'units', h: 'hours', min: 'minutes', mmol: 'millimoles', ng: 'nanograms' };
    s = s.replace(/(\d)\s?(mg|ml|mL|kg|g|L|dL|IU|iu|U|h|min|mmol|ng)(?![A-Za-z0-9])/g, (_, n, u) => `${n} ${SINGLE[u]}`);
    s = s.replace(/\bd(\d+)\b/g, 'day $1').replace(/(\d)\s\+\s(\d)/g, '$1 plus $2').replace(/\s\/\s/g, ' or ').replace(/\//g, ' or ');

    // Tidy spacing and doubled punctuation left by the rules above.
    return s.replace(/\s+([,.;:])/g, '$1').replace(/([,.;:]){2,}/g, '$1').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s{2,}/g, ' ').trim();
  }

  root.speechText = speechText;
  if (typeof module !== 'undefined' && module.exports) module.exports = { speechText };
})(typeof window !== 'undefined' ? window : globalThis);
