// What the page shows for a given state. Pure, so the build can write the first picture into the HTML.

/** One moment of the app picture in the hero and beside the steps: 0 ask, 1 answer marked, 2 page built, 3 waiting for a yes. */
export const moment = (i) => ({
  orb: ['listening', 'pointing', 'speaking', 'waiting'][i],
  tag: ['Listening', 'Pointing', 'Building', 'Waiting for you'][i],
  small: ['Ask Northbeam anything', 'What’s our biggest deal?', 'Chart these by owner', 'Needs your say-so'][i],
  line: ['What’s our biggest deal?', 'Northwind, at $86,500.', 'Built. It is in your menu.', 'Move Acme to Jan 30?'][i],
  smallInk: i === 3 ? '#2846C6' : '#6B6A63',
  smallW: i === 3 ? 700 : 400,
  tools: i === 0 ? 1 : 0,
  nwBg: i === 1 ? '#DDE7FF' : 'transparent',
  ring: i === 1 ? '#3157EC' : 'transparent',
  note: i === 1 ? 1 : 0,
  acBg: i === 3 ? '#DDE7FF' : 'transparent',
  dash: i === 3 ? '#3157EC' : 'transparent',
  date: i === 3 ? 'Jan 30' : 'Jan 12',
  chart: i === 2 ? 1 : 0,
  menu: i >= 2 ? 1 : 0,
  card: i === 3 ? 1 : 0,
  cardY: i === 3 ? '0px' : '14px',
});

export const START = { hero: 1, step: 0, tryit: false, copied: false, full: false };

export function vals(s) {
  const out = {
    hv: moment(s.hero),
    sv: moment(s.step),
    tryO: s.tryit ? 1 : 0,
    tryY: s.tryit ? '0px' : '8px',
    tryPE: s.tryit ? 'auto' : 'none',
    tryHide: s.tryit ? 'false' : 'true',
    tryTab: s.tryit ? '0' : '-1',
    heroSteps: ['You ask', 'It shows you', 'It builds', 'You say yes'].map((label, i) => ({
      label,
      on: i === s.hero ? 'true' : 'false',
      rule: i === s.hero ? '#3157EC' : '#CFCCC1',
      ink: i === s.hero ? '#111110' : '#5C5A52',
    })),
    shift: '0px',
    copyLabel: s.copied ? 'Copied' : 'Copy',
    fullLabel: s.full ? 'Exit full screen' : 'Full screen',
  };
  for (let i = 0; i < 4; i++) out['op' + i] = s.step === i ? 1 : 0.32;
  return out;
}
