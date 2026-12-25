import pytest

from lightsim.rekordbox import parse
from lightsim.songs import Mixer


def fields(title="One", x=.12, elapsed="01:12", frac=".3"):
    return [(v, x) for v in [title, "Test", "120.00", "Gm", "-02:51", ".4", elapsed, frac] if v]


def library():
    return [dict(id=name, title=name, artist="Test",
                 cues=[dict(beat=0, scene="intro"), dict(beat=144, scene="drop")]) for name in ["One", "Two"]]


def test_deck_order_and_split_fractions():
    a, b = parse(fields("Two", .6, "0:12", "34") + fields())
    assert a.title == "One" and a.seconds == 72.3 and a.resolution == .1
    assert b.title == "Two" and b.seconds == 12.34 and b.resolution == .01
    assert parse(fields("Two", .6))[0] is None
    assert parse(fields(elapsed="1:02,5", frac=""))[0].seconds == 62.5
    assert parse(fields()*4) == [None, None]
    assert parse([("Library", None), ("01:00", None)]) == [None, None]


def test_native_decks():
    mixer = Mixer()
    mixer.control({"source": "rekordbox"}, 0)

    def poll(t, labels):
        mixer.update_display(parse(labels), t, "ok")
        return mixer.resolve(library(), 0, 100, now=t)

    a, b = poll(0, fields() + fields("Two", .6))
    assert not a["playing"] and not b["playing"]
    a, b = poll(.2, fields(frac=".5") + fields("Two", .6, "0:01"))
    assert a["scene"] == "drop" and a["local"] == 1
    assert not b["playing"]  # seek while paused
    a, b = poll(.4, fields(frac=".7") + fields("Two", .6, "0:01", ".5"))
    assert a["playing"] and b["scene"] == "intro"
    assert mixer.resolve(library(), 0, 100, now=.5)[0]["seconds"] == pytest.approx(72.8)
    a, b = poll(.6, fields("Other") + fields("Two", .6, "0:00"))
    assert not a["playing"] and not a["song"] and b["playing"]
    assert not poll(1.2, fields("Two", .6, "0:00"))[1]["playing"]
    assert not poll(2, [])[1]["title"]


def test_whole_seconds_and_source_switch():
    m = Mixer()
    m.control({"source":"rekordbox"}, 0)
    for t in (0, 1):
        m.update_display(parse(fields(elapsed=f"0:0{t}", frac="")), t, "")
    assert m.resolve(library(), 0, 124, 1.9)[0]["playing"]
    assert not m.resolve(library(), 0, 124, 2.6)[0]["playing"]
    m.control({"source":"manual"}, 0)
    assert not m.resolve(library(), 0, 124, 1.2)[0]["title"]
    m.control({"source":"osc"}, 0)
    assert not m.resolve(library(), 0, 124, 1.2)[0]["playing"]
