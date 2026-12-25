// Pattern editor: scenes -> tracks -> (effect x step gate), with live playhead
// and warnings when a light can't physically keep up with the subdivision.
import { S, send, beatNow, scene } from './state.js';
import { $, DIV_LABEL, RATE_OPTS, clamp, clone, colorOf, field, h, on, select, uid } from './util.js';
import { SOLIDS, VISUALS, resolveVisual } from './visuals/library.js';

const GROUPS = ['floods', 'strips', 'strings', 'bulbs'];
const ENV = [['hold', 'Hold'], ['gate', 'Gate'], ['decay', 'Decay'], ['swell', 'Swell'], ['smooth', 'Glide'], ['sine', 'Pulse']];
const SPREAD = [['all', 'Together'], ['alternate', 'Alternate'], ['chase', 'Chase'], ['bounce', 'Bounce'], ['fill', 'Fill'], ['random', 'Random'], ['odd', 'Odd'], ['even', 'Even']];
const FALLBACK = [['pulse', 'Slower'], ['hold', 'Steady'], ['skip', 'Dark']];
const BLEND = [['max', 'Brightest'], ['add', 'Add'], ['over', 'Cover'], ['mask', 'Mask']];
const AXIS = [['x', 'Across'], ['y', 'Down'], ['diag', 'Diagonal'], ['radial', 'Outward'], ['angle', 'Around'], ['rank', 'Light order'], ['u', 'Along light']];
const FX = {
  solid: { label: 'Solid', colors: [1, 1], params: [] },
  cycle: { label: 'Cycle', colors: [2, 6], params: ['rate', 'fade', 'axis', 'spread'] },
  sweep: { label: 'Sweep', colors: [1, 2], params: ['rate', 'width', 'axis', 'bounce', 'reverse', 'bg'] },
  wave: { label: 'Wave', colors: [1, 2], params: ['rate', 'cycles', 'depth', 'axis', 'reverse'] },
  rainbow: { label: 'Rainbow', colors: [0, 0], params: ['rate', 'cycles', 'sat', 'axis', 'reverse'] },
  gradient: { label: 'Gradient', colors: [2, 6], params: ['rate', 'cycles', 'axis', 'scroll'] },
  sparkle: { label: 'Sparkle', colors: [1, 6], params: ['rate', 'density'] },
  split: { label: 'Split', colors: [2, 6], params: ['rate', 'segments'] },
  flicker: { label: 'Flicker', colors: [1, 2], params: ['depth'] },
};
const PARAM = {
  rate: { label: 'Speed', kind: 'rate', def: 4 },
  fade: { label: 'Fade', kind: 'unit', def: 0.3 },
  width: { label: 'Width', kind: 'unit', def: 0.25 },
  depth: { label: 'Depth', kind: 'unit', def: 0.6 },
  density: { label: 'Density', kind: 'unit', def: 0.15 },
  bg: { label: 'Back', kind: 'unit', def: 0 },
  sat: { label: 'Sat', kind: 'unit', def: 1 },
  cycles: { label: 'Repeats', kind: 'num', def: 1, step: 0.25, min: 0, max: 8 },
  spread: { label: 'Travel', kind: 'num', def: 0, step: 0.1, min: 0, max: 4 },
  segments: { label: 'Segments', kind: 'num', def: 0, step: 1, min: 0, max: 32 },
  axis: { label: 'Axis', kind: 'axis', def: 'x' },
  bounce: { label: 'Bounce', kind: 'bool', def: false },
  reverse: { label: 'Reverse', kind: 'bool', def: false },
  scroll: { label: 'Scroll', kind: 'bool', def: true },
};

let root, ed = null;
let selTrack = null; // id of the track whose settings are open
const grids = []; // {grid, cells, t, last} for the playhead
let zoom = 1, brush = 1, linked = false;
const undo = [], redo = [];
function restore(from, to) {
  if (!from.length) return;
  to.push(ed);
  ed = from.pop();
  if (!ed.tracks.some(t=>t.id===selTrack)) selTrack = ed.tracks[0]?.id;
  commit(true, false);
}

function tools() {
  return h('div.tools',
    h('button#undo',{disabled:!undo.length,onclick:()=>restore(undo,redo)},'Undo'),
    h('button#redo',{disabled:!redo.length,onclick:()=>restore(redo,undo)},'Redo'),
    'Brush',select([[1,'100%'],[.75,'75%'],[.5,'50%'],[.25,'25%'],[0,'Erase']],brush,v=>brush=+v),
    h('label.check',h('input',{type:'checkbox',checked:linked,onchange:e=>linked=e.target.checked}),'Link repeats'),
    'Zoom',select([[1,'Fit'],[2,'2x'],[4,'4x']],zoom,v=>{zoom=+v;renderEditor();}),
    h('span.note#tick','Drag to paint / right-drag to erase'),
    h('span.grow'),h('span#position'));
}

function ruler() {
  const beats = ed.bars * 4;
  const div = ed.tracks.find(t=>t.id===selTrack)?.gate.div || 1;
  const rail = h('div.rail',Array.from({length:beats},(_,i)=>h('span',Math.floor(i/4)+1+'.'+(i%4+1))));
  function seek(e) {
    const r = rail.getBoundingClientRect();
    const tick = clamp(Math.floor((e.clientX-r.left)/r.width*beats*div),0,beats*div-1);
    const swing = ed.tracks.find(t=>t.id===selTrack)?.gate.swing || 0;
    const beat = (tick + (div%2===0 && tick%2 ? swing : 0) + 1e-7)/div;
    send('preview',{scene:ed.id,beat});
  }
  rail.onpointerdown = e => {
    if(S.show.settings.output_enabled) return;
    rail.setPointerCapture(e.pointerId); seek(e);
  };
  rail.onpointermove = e => { if(rail.hasPointerCapture(e.pointerId)) seek(e); };
  return h('div.trow',h('span.tlabel', S.show.settings.output_enabled?'Live output':'Scrub ruler'),rail,h('span'));
}

export function initPatterns() {
  root = $('#tab-scenes');
  on('init', loadEditor);
  on('scenes', (id) => {
    // another client (e.g. a phone) edited this scene, or it was added/deleted: reload
    if (!ed || !scene(ed.id) || S.editScene !== ed.id || (id === ed.id && JSON.stringify(scene(id)) !== JSON.stringify(ed))) loadEditor();
    else renderHead();
  });
  on('palette', () => ed && renderEditor());
  on('tab', t => {
    if (t === 'scenes') loadEditor();
    else if (S.status?.engine.preview) send('preview',{scene:null});
  });
  on('settings',()=>ed && renderEditor());
  window.addEventListener('keydown',e=>{
    if(S.tab!=='scenes'||!(e.ctrlKey||e.metaKey)||e.key.toLowerCase()!=='z'||e.target.closest('input')) return;
    e.preventDefault();
    if(e.shiftKey) restore(redo,undo); else restore(undo,redo);
  });
  on('fixtures', () => ed && renderEditor());
  on('status', () => ed && renderWarningsThrottled());
  (function loop() { playhead(); requestAnimationFrame(loop); })();
}

function commit(rerender = false, record = true) {
  const i = S.show.scenes.findIndex((s) => s.id === ed.id);
  if (i < 0) return;
  if(record) {
    undo.push(S.show.scenes[i]);
    if(undo.length>60) undo.shift();
    redo.length=0;
  }
  S.show.scenes[i] = clone(ed);
  send('scene_update',{scene:ed});
  if ($('#undo')) { $('#undo').disabled=!undo.length; $('#redo').disabled=!redo.length; }
  if (rerender) renderEditor();
}

function newScene() {
  send('scene_add', { scene: {
    name: 'New scene', bars: 1, color: S.show.palette.colors[0], utility: false,
    visual: { id: 'currents' },
    tracks: [newTrack()],
  } });
}
function newTrack() {
  return { id: uid('tr'), name: 'Track', target: ['all'], effect: { type: 'solid', colors: ['p0'] },
    gate: { div: 1, bars: 1, steps: [1, 1, 1, 1], env: 'decay', duty: 0.6, spread: 'all', fallback: 'pulse', swing: 0 },
    level: 1, blend: 'max', mute: false, solo: false };
}

// ------------------------------------------------------------------ layout
function loadEditor() {
  if (!scene(S.editScene)) S.editScene = S.show.bank[0] || null;
  const sc = scene(S.editScene);
  if (ed?.id !== sc?.id || JSON.stringify(ed)!==JSON.stringify(sc)) undo.length=redo.length=0;
  if (S.status?.engine.preview && S.status.engine.preview!==sc?.id) send('preview',{scene:null});
  ed = sc ? clone(sc) : null;
  if (ed && !ed.tracks.some((t) => t.id === selTrack)) selTrack = ed.tracks[0]?.id || null;
  renderEditor();
}

function renderEditor() {
  if (!root) return;
  grids.length = 0;
  if (!ed) {
    root.replaceChildren(h('div.pat', h('div.pat-head', h('button', { onclick: newScene }, 'New scene'))));
    return;
  }
  const t = ed.tracks.find((x) => x.id === selTrack);
  const left = $('.timeline',root)?.scrollLeft || 0;
  const width = ed.bars*4*Math.max(44,...ed.tracks.map(tr=>tr.gate.div*13))*zoom+350;
  root.replaceChildren(h('div.pat',
    h('div.pat-head#pat-head'),
    tools(),
    h('div.timeline',h('div.trows',{style:{minWidth:width+'px'}},ruler(),ed.tracks.map((tr,i)=>trackRow(tr,i)))),
      h('button.add-track', { onclick: () => { const nt = newTrack(); ed.tracks.push(nt); selTrack = nt.id; commit(true); } }, 'Add track'),
    t ? trackPanel(t, ed.tracks.indexOf(t)) : null));
  $('.timeline',root).scrollLeft=left;
  renderHead();
  renderWarnings();
}

function renderHead() {
  const box = $('#pat-head', root);
  if (!box || !ed) return;
  const previewing = S.status?.engine.preview === ed.id;
  const opts = S.show.bank.map((id) => scene(id)).filter(Boolean).map((s) => [s.id, s.name]);
  const vis = resolveVisual(ed.visual);
  box.replaceChildren(
    select(opts, ed.id, (v) => { S.editScene = v; selTrack = null; loadEditor(); }, { class: 'scene-pick', 'aria-label': 'Scene' }),
    h('input.name#sc-name', { type: 'text', value: ed.name, 'aria-label': 'Name', oninput: (e) => { ed.name = e.target.value; commit(); } }),
    select([[1, '1 bar'], [2, '2 bars'], [4, '4 bars'], [8, '8 bars']], ed.bars, (v) => {
      ed.bars = parseInt(v);
      ed.tracks.forEach((x) => { if (x.gate.bars > ed.bars) resample(x, x.gate.div, ed.bars); });
      commit(true);
    }, { id: 'sc-bars', 'aria-label': 'Loop length' }),
    h('label.field-inline', 'TV',
      select([...SOLIDS, ...VISUALS.map((v) => [v.id, v.name])], vis.id, (v) => { ed.visual = { ...ed.visual, id: v }; commit(); }, { id: 'sc-visual', 'aria-label': 'TV visual' })),
    h('label.check', { title: 'Autopilot skips this scene' },
      h('input#sc-utility', { type: 'checkbox', checked: !!ed.utility, onchange: (e) => { ed.utility = e.target.checked; commit(); } }), 'Skip in auto'),
    h('span.grow'),
    h('button#audition', { class: previewing ? 'on' : '', title: 'Play this scene while editing',
      onclick: (e) => { const on = S.status?.engine.preview !== ed.id || S.status.engine.scrub != null; send('preview', { scene: on ? ed.id : null }); e.target.classList.toggle('on', on); } }, 'Audition'),
    h('button', { onclick: () => send('launch', { scene: ed.id }) }, 'Launch'),
    h('button', { onclick: newScene }, 'New'),
    h('button', { onclick: () => send('scene_add', { scene: { ...clone(ed), name: ed.name + ' copy' } }) }, 'Copy'),
    h('button', { onclick: (e) => confirmDelete(e.target) }, 'Delete'));
}

function confirmDelete(btn) {
  if (btn.dataset.armed) { send('scene_delete', { id: ed.id }); return; }
  btn.dataset.armed = '1';
  btn.textContent = 'Sure?';
  btn.classList.add('alert');
  setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = 'Delete'; btn.classList.remove('alert'); } }, 3000);
}

function maxBarsFor(div) { return [8, 4, 2, 1].find((b) => b <= ed.bars) || 1; }

/** Change subdivision/length but keep the rhythm where it was in time. */
function resample(t, div, bars) {
  const g = t.gate;
  const oldN = g.steps.length, oldDiv = g.div;
  const n = bars * 4 * div;
  const out = Array(n).fill(0);
  for (let i=0; i<bars*4*oldDiv; i++) {
    const k = Math.min(n-1,Math.round(i*div/oldDiv));
    out[k] = Math.max(out[k],g.steps[i%oldN]);
  }
  g.div = div; g.bars = bars; g.steps = out;
}

function targetLabel(t) {
  const tg = t.target?.length ? t.target : ['all'];
  return tg.includes('all') ? 'All' : tg.map((g) => S.show.fixtures.find(f=>f.id===g)?.name || g[0].toUpperCase() + g.slice(1)).join('+');
}

// ------------------------------------------------------------------ one row per track
function trackRow(t, i) {
  const g = t.gate;
  const pal = S.show.palette.colors;
  const c0 = t.effect.type === 'rainbow' ? 'conic-gradient(red, yellow, lime, cyan, blue, magenta, red)' : colorOf((t.effect.colors || ['p0'])[0], pal);
  const row = h('div.trow', { class: [t.id === selTrack ? 'sel' : '', t.mute ? 'muted-t' : ''].join(' '), 'data-track': t.id },
    h('button.tlabel', { onclick: () => { selTrack = t.id; renderEditor(); } },
      h('i.dotc', { style: { background: c0 } }),
      h('b', t.name), h('small', `${targetLabel(t)} ${DIV_LABEL[g.div]}`), h('span.wicon', { hidden: true, title: 'Some lights can’t keep up' }, '!')),
    stepGrid(t),
    h('div.trow-tools',
      h('button.xs', { class: t.mute ? 'on' : '', title: 'Mute', onclick: () => { t.mute = !t.mute; commit(true); } }, 'M'),
      h('button.xs', { class: t.solo ? 'on' : '', title: 'Solo', onclick: () => { t.solo = !t.solo; commit(true); } }, 'S'),
      h('input', { type: 'range', min: 0, max: 1, step: 0.01, value: t.level, title: 'Track level', 'aria-label': `${t.name} level`, style: { width: '70px' },
        oninput: (e) => { t.level = parseFloat(e.target.value); commit(); } })));
  return row;
}

// ------------------------------------------------------------------ settings panel for the selected track
function trackPanel(t, i) {
  const g = t.gate;
  const target = t.target?.length ? t.target : ['all'];
  const setTarget = (grp) => {
    if (grp === 'all') t.target = ['all'];
    else {
      let s = target.filter((x) => GROUPS.includes(x));
      s = s.includes(grp) ? s.filter((x) => x !== grp) : [...s, grp];
      t.target = s.length ? s : ['all'];
    }
    commit(true);
  };
  const maxBars = maxBarsFor(g.div);
  const fill = (fn) => () => { fn(); commit(true); };
  return h('div.tpanel',
    h('div.ctl',
      field('Track', h('input.tname', { type: 'text', value: t.name, oninput: (e) => { t.name = e.target.value; root.querySelector('.sel .tlabel b').textContent=t.name; commit(); } })),
      field('Lights', h('span.seg', ['all', ...GROUPS].map((grp) =>
        h('button', { class: target.includes(grp) ? 'on' : '', onclick: () => setTarget(grp) }, grp === 'all' ? 'All' : grp[0].toUpperCase() + grp.slice(1))))),
      field('Fixture',select([['','Groups'],...S.show.fixtures.filter(f=>f.shape!=='screen').map(f=>[f.id,f.name])],
        S.show.fixtures.some(f=>f.id===target[0])?target[0]:'',v=>{t.target=[v||'all'];commit(true);})),
      field('Step', select(S.divs.map((d) => [d, DIV_LABEL[d]]), g.div, (v) => { const d = parseInt(v); resample(t, d, Math.min(g.bars, maxBarsFor(d))); commit(true); })),
      field('Length', select([1, 2, 4, 8].filter((b) => b <= maxBars).map((b) => [b, `${b} bar${b > 1 ? 's' : ''}`]), Math.min(g.bars, maxBars),
        (v) => { resample(t, g.div, parseInt(v)); commit(true); })),
      field('Shape', select(ENV, g.env, (v) => { g.env = v; commit(true); })),
      field('On %', h('input', { disabled: !['gate','decay','swell'].includes(g.env), type: 'number', min: 5, max: 100, step: 5, value: Math.round((g.duty ?? 0.5) * 100),
        onchange: (e) => { g.duty = clamp(e.target.value / 100, 0.05, 1); commit(); renderWarnings(); } })),
      field('Spread', select(SPREAD, g.spread, (v) => { g.spread = v; commit(); })),
      field('Slow lights', select(FALLBACK, g.fallback, (v) => { g.fallback = v; commit(); renderWarnings(); })),
      g.div % 2 === 0 ? field('Swing %', h('input', { type: 'number', min: 0, max: 60, step: 5, value: Math.round((g.swing || 0) * 100),
        onchange: (e) => { g.swing = clamp(e.target.value / 100, 0, 0.6); commit(); } })) : null,
      field('Mix', select(BLEND, t.blend || 'max', (v) => { t.blend = v; commit(); })),
      h('span.seg.end',
        h('button', { title: 'Move up', disabled: i === 0, onclick: () => { ed.tracks.splice(i - 1, 0, ed.tracks.splice(i, 1)[0]); commit(true); } }, 'Up'),
        h('button', { title: 'Move down', disabled: i === ed.tracks.length - 1, onclick: () => { ed.tracks.splice(i + 1, 0, ed.tracks.splice(i, 1)[0]); commit(true); } }, 'Down'),
        h('button', { title: 'Duplicate track', onclick: () => { const c = { ...clone(t), id: uid('tr'), name: t.name + ' 2' }; ed.tracks.splice(i + 1, 0, c); selTrack = c.id; commit(true); } }, 'Copy'),
        h('button', { title: 'Delete track', onclick: () => { ed.tracks.splice(i, 1); selTrack = ed.tracks[Math.max(0, i - 1)]?.id; commit(true); } }, 'Delete'))),
    effectRow(t),
    h('div.step-tools',
      ...[['All', () => g.steps.fill(1)], ['None', () => g.steps.fill(0)],
        ['Beats', () => g.steps.forEach((_, k) => (g.steps[k] = k % g.div === 0 ? 1 : 0))],
        ['Offbeats', () => g.steps.forEach((_, k) => (g.steps[k] = g.div >= 2 && k % g.div === g.div / 2 ? 1 : 0))],
        ['2 & 4', () => g.steps.forEach((_, k) => (g.steps[k] = k % g.div === 0 && Math.floor(k / g.div) % 2 === 1 ? 1 : 0))],
        ['Invert', () => g.steps.forEach((v, k) => (g.steps[k] = v > 0 ? 0 : 1))],
        ['◀', () => g.steps.push(g.steps.shift())], ['▶', () => g.steps.unshift(g.steps.pop())],
        ['Random', () => g.steps.forEach((_, k) => (g.steps[k] = Math.random() < 0.35 ? (Math.random() < 0.3 ? 0.5 : 1) : 0))],
      ].map(([label, fn]) => h('button.xs', { disabled:label==='Offbeats' && g.div%2!==0, onclick: fill(fn) }, label))),
    h('div.warnings', { 'data-track': t.id }));
}

function stepGrid(t) {
  const g=t.gate, n=ed.bars*4*g.div;
  let loop=g.steps.length, expanded=false;
  const grid=h('div.steps',{style:{gridTemplateColumns:'repeat('+n+', minmax(0,1fr))'}});
  const cells=Array.from({length:n},(_,k)=>h('div.step',{
    class:(k%loop===0?'bar':k%g.div===0?'beat':'')+(k>=loop?' repeat':'')
  }));
  const draw=k=>{
    const v=g.steps[k%loop];
    cells[k].style.setProperty('--value',v*100+'%');
    cells[k].title='Bar '+(1+Math.floor(k/g.div/4))+' / Beat '+(1+Math.floor(k/g.div)%4)+' / Tick '+(1+k%g.div)+' of '+g.div+' / '+Math.round(v*100)+'%';
  };
  cells.forEach((_,k)=>draw(k));
  grid.append(...cells);
  let paint=null, last;
  const hit=e=>{
    const r=grid.getBoundingClientRect();
    return clamp(Math.floor((e.clientX-r.left)*n/r.width),0,n-1);
  };
  const move=e=>{
    const k=hit(e);
    if(paint!==null) {
      for(let j=Math.min(k,last);j<=Math.max(k,last);j++){
        g.steps[j%loop]=paint;
        for(let a=j%loop;a<n;a+=loop) draw(a);
      }
      last=k;
    }
    $('#tick').textContent=cells[k].title;
  };
  grid.oncontextmenu=e=>e.preventDefault();
  grid.onpointerdown=e=>{
    if(paint!==null) return;
    e.preventDefault();
    selTrack=t.id;
    if (!linked && loop<n) {
      resample(t,g.div,ed.bars);
      loop=n;
      expanded=true;
      cells.forEach(cell=>cell.classList.remove('repeat'));
    }
    last=hit(e);
    const value = e.button === 2 ? 0 : e.shiftKey ? .5 : brush;
    paint=g.steps[last%loop]===value?0:value;
    grid.setPointerCapture(e.pointerId);
    move(e);
  };
  grid.onpointermove=move;
  grid.onlostpointercapture=()=>{
    if(paint===null) return;
    paint=null;
    commit(expanded || !root.querySelector('.tpanel .warnings[data-track="'+t.id+'"]'));
  };
  grids.push({grid,cells,t,last:-1});
  return grid;
}

function effectRow(t) {
  const fx = t.effect;
  const def = FX[fx.type] || FX.solid;
  const row = h('div.ctl',
    field('Look', select(Object.entries(FX).map(([k, v]) => [k, v.label]), fx.type, (v) => {
      const d = FX[v];
      const keep = fx.colors || ['p0'];
      t.effect = { type: v, colors: d.colors[1] ? keep.slice(0, d.colors[1]) : [] };
      while (t.effect.colors.length < d.colors[0]) t.effect.colors.push(`p${t.effect.colors.length % 4}`);
      d.params.forEach((p) => (t.effect[p] = fx[p] ?? PARAM[p].def));
      commit(true);
    })));
  if (def.colors[1] > 0) row.append(field('Colours', colorChips(t)));
  for (const p of def.params) {
    const P = PARAM[p];
    const val = fx[p] ?? P.def;
    const set = (v) => { fx[p] = v; commit(); };
    let ctl;
    if (P.kind === 'rate') ctl = select(RATE_OPTS, val, (v) => set(parseFloat(v)));
    else if (P.kind === 'axis') ctl = select(AXIS, val, set);
    else if (P.kind === 'bool') ctl = h('input', { type: 'checkbox', checked: !!val, onchange: (e) => set(e.target.checked) });
    else if (P.kind === 'unit') ctl = h('input', { type: 'range', min: 0, max: 1, step: 0.01, value: val, style: { width: '84px' }, oninput: (e) => set(parseFloat(e.target.value)) });
    else ctl = h('input', { type: 'number', min: P.min, max: P.max, step: P.step, value: val, onchange: (e) => set(parseFloat(e.target.value)) });
    row.append(field(P.label, ctl));
  }
  return row;
}

function colorChips(t) {
  const fx = t.effect;
  const [min, max] = FX[fx.type].colors;
  const pal = S.show.palette.colors;
  const wrap = h('div.colors');
  fx.colors.forEach((c, i) => {
    wrap.append(h('button.cchip', { style: { background: colorOf(c, pal) }, title: c,
      onclick: (e) => colorMenu(e.currentTarget, c, (nc) => { if (nc == null) fx.colors.splice(i, 1); else fx.colors[i] = nc; commit(true); }, fx.colors.length > min) },
    /^p\d$/.test(c) ? c : ''));
  });
  if (fx.colors.length < max) wrap.append(h('button.xs', { onclick: () => { fx.colors.push(`p${fx.colors.length % 4}`); commit(true); } }, '+'));
  return wrap;
}

function colorMenu(anchor, cur, done, canRemove) {
  document.querySelector('.cmenu')?.remove();
  const pal = S.show.palette.colors;
  const r = anchor.getBoundingClientRect();
  const close = () => { menu.remove(); document.removeEventListener('pointerdown', outside, true); };
  const outside = (e) => { if (!menu.contains(e.target)) close(); };
  const pick = (v) => { close(); done(v); };
  const custom = /^#/.test(cur) ? cur : colorOf(cur, pal);
  const menu = h('div.cmenu', { style: { left: `${Math.min(r.left, innerWidth - 240)}px`, top: `${Math.max(8, r.top - 118)}px` } },
    h('div.cmenu-row', pal.slice(0, 4).map((c, i) => h('button.cchip', { style: { background: c }, onclick: () => pick(`p${i}`) }, `p${i}`)),
      h('button.cchip', { style: { background: '#fff' }, onclick: () => pick('white') }, 'W')),
    h('div.cmenu-row', h('input', { type: 'color', value: custom, 'aria-label': 'Fixed colour', onchange: (e) => pick(e.target.value) }),
      canRemove ? h('button.xs', { onclick: () => pick(null) }, 'Remove') : null));
  document.body.append(menu);
  setTimeout(() => document.addEventListener('pointerdown', outside, true));
}

// ------------------------------------------------------------------ physical limits
function divisors(d) { const o = []; for (let c = 1; c <= d; c++) if (d % c === 0) o.push(c); return o; }
function fmtDiv(d) { return d === 1 ? '1-beat' : DIV_LABEL[d].replace(' trip', '-triplet'); }

export function analyzeTrack(t) {
  const st = S.show.settings;
  const bpm = (S.status?.clock.bpm || S.bpm || 120) * (S.status?.clock.speed || 1);
  const beatMs = 60000 / bpm;
  const fps = st.fps || 60;
  const cap = st.max_flash_hz || 0;
  const g = t.gate;
  const k = g.env === 'gate' && g.duty < 1 ? Math.max(0.05, Math.min(g.duty, 1 - g.duty)) : ['decay', 'swell'].includes(g.env) ? 0.5 : 1;
  const tgt = t.target?.length ? t.target : ['all'];
  const fxs = S.show.fixtures.filter((f) => f.shape !== 'screen' && (tgt.includes('all') || tgt.includes(f.group) || tgt.includes(f.id)));
  if (!fxs.length) return [{ info: true, text: 'No lights in this group.' }];
  const groups = new Map();
  for (const f of fxs) {
    const mp = Math.max(f.caps.min_pulse_ms, cap > 0 ? 500 / cap : 0);
    const up = 980 / Math.min(f.caps.update_hz, fps);
    let c = 1;
    for (const d of divisors(g.div)) { const step = beatMs / d; if (step * k >= mp && step >= up && step * k >= .95 * up) c = d; }
    if (c < g.div) (groups.get(c) || groups.set(c, []).get(c)).push(f.name);
  }
  const out = [];
  const what = { pulse: (c) => `pulse at ${fmtDiv(c)} instead`, hold: () => 'hold a steady glow instead', skip: () => 'stay dark for this track' };
  for (const [c, names] of groups) {
    const list = names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ');
    out.push({ text: `${list}: too fast at ${Math.round(bpm)} BPM, will ${what[g.fallback || 'pulse'](c)}` });
  }
  return out;
}

function renderWarnings() {
  if (!ed) return;
  for (const t of ed.tracks) {
    const box = root.querySelector(`.warnings[data-track="${t.id}"]`);
    if (!box) continue; // only the open track shows its warnings in full
    const ws = analyzeTrack(t);
    const key = JSON.stringify(ws);
    if (box.dataset.key === key) continue;
    box.dataset.key = key;
    box.replaceChildren(...ws.map((w) => h('div.warn', { class: w.info ? 'info' : '' }, w.text)));
  }
  for (const t of ed.tracks) {
    const icon = root.querySelector(`.trow[data-track="${t.id}"] .wicon`);
    if (icon) icon.hidden = !analyzeTrack(t).some((w) => !w.info);
  }
}
let lastWarn = 0;
function renderWarningsThrottled() {
  const now = performance.now();
  if (now - lastWarn > 1000) { lastWarn = now; renderWarnings(); }
}

// ------------------------------------------------------------------ playhead
function playhead() {
  if (!root || root.hidden || !grids.length) return;
  const e=S.status?.engine;
  const preview=e?.preview===ed.id;
  const deck=e?.mixer.decks.find(d=>d.scene===ed.id);
  const b=preview && e.scrub!=null ? e.scrub : !preview && deck ? deck.local+beatNow()-e.beat : beatNow();
  const btn=$('#audition');
  btn.classList.toggle('on',preview);
  btn.textContent=preview?(e.scrub==null?'Stop audition':'Resume'):'Audition';
  const position=((b%(ed.bars*4))+ed.bars*4)%(ed.bars*4);
  $('#position').textContent='Bar '+(1+Math.floor(position/4))+' / Beat '+(1+position%4).toFixed(2);
  for (const gr of grids) {
    const g = gr.t.gate;
    const x=position*g.div;
    const k=g.swing && g.div%2===0 ? 2*Math.floor(x/2)+Number(x%2>=1+g.swing) : Math.floor(x);
    if (k === gr.last) continue;
    gr.cells[gr.last]?.classList.remove('play');
    gr.cells[k]?.classList.add('play');
    gr.last = k;
  }
}
