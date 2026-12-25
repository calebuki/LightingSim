import time
from types import SimpleNamespace

import numpy as np

from lightsim.engine import Engine, CompiledTrack, Layout
from lightsim.fixtures import make_fixture
from lightsim.presets import track, solid, pat
from lightsim.show import Show
from lightsim.songs import Mixer, clean_song


def song(sid, first, second):
    return clean_song(dict(id=sid, title=sid, artist="DJ",
                           cues=[dict(beat=8, scene=second), dict(beat=0, scene=first)]), {"r", "b"})


def test_osc_seek_stop_and_unknown_track():
    mixer = Mixer()
    songs = [song("First", "r", "b")]
    mixer.control({"follow": True}, 0)
    mixer.receive("/track/1/title", " first ", 0)
    mixer.receive("/track/1/artist", "dj", 0)
    mixer.receive("/beat/1", 7.99, 0)
    mixer.receive("/beat/1", 8, .01)
    assert mixer.resolve(songs, 0, 120, .01)[0]["scene"] == "b"
    mixer.receive("/beat/1", 2, .2)
    assert mixer.resolve(songs, 0, 120, .2)[0]["scene"] == "r"
    mixer.receive("/beat/1", 2, .8)
    assert mixer.resolve(songs, 0, 120, .8)[0]["scene"] is None
    mixer.receive("/track/1/title", "Unmapped", 1)
    mixer.receive("/beat/1", 0, 1)
    mixer.receive("/beat/1", 1, 1.1)
    assert mixer.resolve(songs, 0, 120, 1.1)[0]["scene"] is None


def test_two_decks_render_one_frame_and_persist_only_songs(tmp_path):
    path = tmp_path / "show.json"
    show = Show(path)
    show.data.update(fixtures=[make_fixture("virtual", .5, .5)], bank=["r", "b"],
                     scenes=[dict(id=sid, tracks=[track("t", ["all"], solid(color))])
                             for sid, color in [("r", "#ff0000"), ("b", "#0000ff")]],
                     songs=[song("A", "r", "b"), song("B", "b", "r")])
    show.save()
    eng = Engine(Show(path), SimpleNamespace(bpm=120, speed=1, beat=lambda t=None: 0))
    assert eng.show.data["songs"] == show.data["songs"]
    assert not any(d["scene"] for d in eng.status()["mixer"]["decks"])

    def rgb(**msg):
        eng.mixer.control(msg, 0)
        eng.next_update[:] = 0
        return tuple(eng.tick(time.perf_counter())[0][:3])

    assert rgb(index=0, song="A", playing=True, mix=1) == (255, 0, 0)
    assert rgb(index=1, song="B", playing=True) == (0, 0, 255)
    assert rgb(mix=.25) == (191, 0, 64)
    assert rgb(index=0, beat=8) == (0, 0, 255)
    assert rgb(index=0, playing=False, mix=0) == (0, 0, 255)
    eng.master = 0
    assert rgb(mix=.5) == (0, 0, 0)


def test_gate_width_and_last_tick_of_eight_bars():
    lay = Layout([make_fixture("strip_wled", .5, .5)], 1)
    gate = pat(32, 8, "." * 1023 + "x")
    ct = CompiledTrack(track("hit", ["all"], solid(), gate, env="gate", duty=.25), lay)

    def at(tick):
        return ct.gate(np.array([tick/32]), 1000, np.zeros(1), np.array([500]))[0]

    assert [at(t) for t in (1022, 1023, 1023.24, 1023.25, 1024)] == [0, 1, 1, 0, 0]

