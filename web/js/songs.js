import { S, scene, send } from './state.js';
import { $, h, on, select, uid, showTab, toast, clone } from './util.js';

let selected = '',
  last = '';
const deck = (data) => send('deck', data);
const label = (s) => [s.artist, s.title].filter(Boolean).join(' — ');
const choose = (id) => {
  selected = id;
  render();
};

export function initSongs() {
  on('init', render);
  on('scenes', render);
  on('songs', (id) => choose(id || ''));
  on('status', ({ engine }) => {
    const m = engine.mixer;
    const sig = JSON.stringify([m.source, m.message, m.listening, ...m.decks.map((d) => [d.song, d.title, d.artist, d.playing])]);
    if (last !== sig) {
      last = sig;
      renderDecks();
    }
    m.decks.forEach((d, i) => {
      const status = $('#transport' + i);
      if (!status) return;
      const time = d.seconds == null ? '' : Math.floor(d.seconds / 60) + ':' +
        (Math.floor(d.seconds * 10) % 600 / 10).toFixed(1).padStart(4, '0') + ' · ' + d.bpm + ' BPM · ~';
      status.textContent = m.follow && !d.title ? '' : time + 'Beat ' + (d.beat + 1).toFixed(2) +
        ' · ' + (scene(d.scene)?.name || (d.playing ? 'Playing · No match' : 'Stopped'));
    });
    const fader = $('#crossfade');
    if (fader && document.activeElement !== fader) fader.value = m.mix;
    if ($('#balance')) $('#balance').textContent = Math.round(100 - m.mix * 100) + ' / ' + Math.round(m.mix * 100);
  });
}

function renderDecks() {
  const m = S.status?.engine.mixer;
  if (!m || !$('#decks')) return;
  const options = [['', 'Load song'], ...S.show.songs.map((s) => [s.id, label(s)])];
  function strip(d, index) {
    const action = (data) => deck({ index, ...data });
    return h(
      'div.deck',
      h('strong', 'Deck ' + 'AB'[index]),
      m.follow
        ? h('span', label(d) || 'No track detected')
        : select(options, d.song, (song) => action({ song }), { 'aria-label': 'Deck ' + 'AB'[index] }),
      h(
        'div.tools',
        m.follow
          ? d.title && !d.song
            ? h('button', { onclick: () => create(d.title, d.artist) }, 'Create show')
            : null
          : [
              h(
                'button',
                { class: d.playing ? 'on' : '', disabled: !d.song, onclick: () => action({ playing: !d.playing }) },
                d.playing ? 'Pause' : 'Play',
              ),
              h('button', { disabled: !d.song, onclick: () => action({ beat: 0 }) }, 'Restart'),
              h('input', {
                type: 'number',
                min: 1,
                step: 'any',
                placeholder: 'Beat',
                title: 'Seek to beat',
                onchange: (e) => {
                  if (e.target.value) action({ beat: +e.target.value - 1 });
                  e.target.value = '';
                },
              }),
            ],
        d.song ? h('button', { onclick: () => choose(d.song) }, 'Edit show') : null,
      ),
      h('span.note', { id: 'transport' + index }),
    );
  }
  $('#decks').replaceChildren(
    strip(m.decks[0], 0),
    h(
      'div.deck.mix',
      h(
        'div.tools',
        ...[['rekordbox', 'Rekordbox'], ['manual', 'Manual'], ['osc', 'OSC']].map(([source, name]) =>
          h('button', {
            class: m.source === source ? 'on' : '',
            disabled: (source === 'rekordbox' && !m.native) || (source === 'osc' && !m.listening),
            onclick: () => m.source !== source && deck({ source }),
          }, name)),
      ),
      h('span#balance'),
      h(
        'div.tools',
        h('button', { onclick: () => deck({ mix: 0 }) }, 'A'),
        h('input#crossfade', {
          type: 'range',
          min: 0,
          max: 1,
          step: 0.01,
          value: m.mix,
          'aria-label': 'Deck crossfade',
          oninput: (e) => deck({ mix: +e.target.value }),
        }),
        h('button', { onclick: () => deck({ mix: 1 }) }, 'B'),
      ),
      h('button.quiet', { onclick: () => deck({ mix: 0.5 }) }, 'Equal mix'),
    ),
    strip(m.decks[1], 1),
  );
  $('#osc-info').textContent = m.source === 'rekordbox' ? m.message : m.source === 'manual'
    ? 'Load a show on each deck and press Play on the downbeat.' : m.listening
    ? 'Rekordbox via OSC · 127.0.0.1:4460 · Send deck 1/2 title, artist and continuous beat. Link supplies tempo only.'
    : 'OSC port 4460 unavailable. Close the other listener and restart.';
}

function create(title, artist) {
  if (!title.trim() || !S.show.bank.length) return toast('Enter a title and create at least one scene.', true);
  send('song_save', { id: uid('song'), title, artist, cues: [{ beat: 0, scene: S.editScene || S.show.bank[0] }] });
}

function render() {
  if (!S.show) return;
  const songs = S.show.songs;
  const song = clone(songs.find((s) => s.id === selected) || songs[0] || null);
  selected = song?.id;
  const title = h('input', { placeholder: 'Song title', maxlength: 256, required: true });
  const artist = h('input', { placeholder: 'Artist', maxlength: 256 });
  const root = $('#tab-songs');
  root.replaceChildren(
    h('div#decks'),
    h('p.note#osc-info'),
    h(
      'form.tools',
      {
        onsubmit: (e) => {
          e.preventDefault();
          create(title.value, artist.value);
        },
      },
      title,
      artist,
      h('button', 'New show'),
    ),
  );
  renderDecks();
  if (!song) return;
  const save = () => send('song_save', song);
  const opts = S.show.scenes.map((s) => [s.id, s.name]);
  const end = song.cues.at(-1).beat + 32;
  const add = () => {
    song.cues.push({ beat: end, scene: song.cues.at(-1).scene });
    save();
  };
  root.append(
    h(
      'div.tools',
      select(
        songs.map((s) => [s.id, label(s)]),
        selected,
        choose,
        { 'aria-label': 'Song show' },
      ),
      h('button', { onclick: add }, '+ Scene change'),
      h(
        'button',
        {
          onclick: () => {
            title.value = song.title;
            artist.value = song.artist;
            const form = title.form;
            form.querySelector('button').textContent = 'Save title and artist';
            form.onsubmit = (e) => {
              e.preventDefault();
              saveDetails();
            };
            function saveDetails() {
              song.title = title.value;
              song.artist = artist.value;
              save();
            }
            title.focus();
          },
        },
        'Rename',
      ),
      h('span.grow'),
      h(
        'button',
        {
          onclick: (e) => {
            if (e.target.textContent === 'Confirm delete') send('song_delete', { id: selected });
            else e.target.textContent = 'Confirm delete';
          },
        },
        'Delete show',
      ),
    ),
    h(
      'div.arrange',
      song.cues.map((c, i) =>
        h(
          'button',
          {
            style: { flex: String((song.cues[i + 1]?.beat ?? end) - c.beat), borderTopColor: scene(c.scene)?.color },
            onclick: () => $('#cue' + i).focus(),
          },
          c.beat + 1 + ' · ' + scene(c.scene)?.name,
        ),
      ),
    ),
    ...song.cues.map((c, i) =>
      h(
        'div.tools',
        'Beat',
        h('input', {
          id: 'cue' + i,
          type: 'number',
          min: 1,
          step: 'any',
          value: c.beat + 1,
          disabled: !i,
          onchange: (e) => {
            const beat = +e.target.value - 1;
            if (beat <= 0 || song.cues.some((x) => x !== c && x.beat === beat)) {
              e.target.value = c.beat + 1;
              return toast('Choose an unused beat after 1.', true);
            }
            c.beat = beat;
            save();
          },
        }),
        select(opts, c.scene, (v) => {
          c.scene = v;
          save();
        }),
        h(
          'button',
          {
            onclick: () => {
              S.editScene = c.scene;
              showTab('scenes');
            },
          },
          'Edit scene',
        ),
        h(
          'button',
          {
            onclick: () =>
              send('scene_add', {
                scene: { ...scene(c.scene), name: song.title + ' / ' + (c.beat + 1), utility: true },
                song: selected,
                beat: c.beat,
              }),
          },
          'Make song copy',
        ),
        i
          ? h(
              'button.quiet',
              {
                onclick: () => {
                  song.cues.splice(i, 1);
                  save();
                },
              },
              'Remove',
            )
          : null,
      ),
    ),
  );
}
