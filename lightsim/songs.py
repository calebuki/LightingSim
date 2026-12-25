"""Two volatile transports over a persistent library of beat-indexed scenes."""
import math
import sys
import time
from dataclasses import dataclass


def key(title, artist):
    return tuple(" ".join(v.casefold().split()) for v in (title, artist))


def clean_song(song, scenes):
    title = str(song["title"]).strip()[:256]
    cues = {}
    for cue in song["cues"]:
        beat = float(cue["beat"])
        if 0 <= beat <= 100000 and cue["scene"] in scenes:
            cues[beat] = cue["scene"]
    if not title or 0 not in cues:
        raise ValueError("Choose a title and opening scene")
    return dict(id=str(song["id"]), title=title, artist=str(song.get("artist", "")).strip()[:256],
                cues=[dict(beat=b, scene=cues[b]) for b in sorted(cues)])


@dataclass
class Deck:
    song: str = ""
    playing: bool = False
    anchor: float = 0
    beat: float = 0
    title: str = ""
    artist: str = ""
    moved: float = -math.inf
    received: float = -math.inf
    bpm: float = 0
    sampled: bool = False
    seconds: float = 0
    resolution: float = 0
    rate: float = 1
    timeout: float = .45


class Mixer:
    def __init__(self):
        self.decks = [Deck(), Deck()]
        self.inputs = [Deck(), Deck()]
        self.source = "rekordbox" if sys.platform in ("win32", "darwin") else "manual"
        self.display = [Deck(), Deck()]
        self.message = "Waiting for Rekordbox"
        self.last_read = -math.inf
        self.mix = 0.0
        self.listening = False

    @property
    def follow(self):
        return self.source != "manual"

    def update_display(self, readings, now, message):
        self.message, self.last_read = message, now
        for i, r in enumerate(readings):
            d = self.display[i]
            if r is None:
                self.display[i] = Deck()
                continue
            if (r.title, r.artist) != (d.title, d.artist) or now - d.received > 2:
                d = self.display[i] = Deck(title=r.title, artist=r.artist)
            dt = now - d.received
            change = r.seconds - d.seconds
            if d.sampled and change:
                # Distinguish normal advancement from a seek on a paused deck.
                advancing = 0 < change <= 2 * dt + r.resolution + .05
                if advancing or now - d.moved < d.timeout:
                    d.moved = now
                if advancing and dt > .04 and r.resolution <= .1:
                    d.rate = .8*d.rate + .2*min(1.5, max(.5, change/dt))
            if not d.sampled or change:
                d.timeout = max(.45, r.resolution * 1.5, min(1.5, dt * 2.5) if d.sampled else 0)
            d.sampled, d.received = True, now
            d.seconds, d.resolution, d.bpm = r.seconds, r.resolution, r.bpm
            d.beat = r.seconds * r.bpm / 60

    def control(self, msg, clock):
        if "mix" in msg:
            self.mix = min(1., max(0., float(msg["mix"])))
        if "source" in msg or "follow" in msg:
            source = msg.get("source", "osc" if msg.get("follow") else "manual")
            if source not in ("manual", "osc", "rekordbox"):
                raise ValueError("Unknown deck source")
            if source != self.source:
                for deck in self.decks:
                    if deck.playing:
                        deck.beat += clock - deck.anchor
                        deck.playing = False
                self.source = source
                self.display = [Deck(), Deck()]
                self.message = "Waiting for Rekordbox"
        elif "index" in msg and self.follow:
            self.source = "manual"
        if "index" in msg:
            d = self.decks[int(msg["index"])]
            if d.playing:
                d.beat += clock - d.anchor
            d.anchor = clock
            if "song" in msg:
                d.song, d.beat, d.playing = msg["song"], 0, False
            if "beat" in msg:
                d.beat = min(100000., max(0., float(msg["beat"])))
            d.playing = bool(msg.get("playing", d.playing))

    def receive(self, address, value, now):
        parts = address.split("/")
        if len(parts) < 3 or parts[2] not in ("1", "2"):
            return
        d = self.inputs[int(parts[2])-1]
        if parts[1] == "track" and parts[3:] in (["title"], ["artist"]):
            value = str(value).strip()[:256]
            if getattr(d, parts[3]) != value:
                setattr(d, parts[3], value)
                d.sampled, d.moved = False, -math.inf
        elif isinstance(value, (int, float)) and math.isfinite(value):
            if parts[1] == "beat" and len(parts) == 3 and abs(value) < 100000:
                if d.sampled and d.beat != value:
                    d.moved = now
                d.beat, d.received, d.sampled = value, now, True
            elif parts[1:] == ["bpm", parts[2], "current"] and 1 <= value <= 400:
                d.bpm = value

    def resolve(self, songs, clock, bpm, now=None):
        now = time.perf_counter() if now is None else now
        rows = []
        native = self.source == "rekordbox"
        sources = self.display if native else self.inputs
        for i, src in enumerate(sources):
            if native and now - self.last_read > 2:
                src = Deck()
            seconds = None
            d = self.decks[i]
            if self.follow:
                song = next((s for s in songs if key(s["title"], s["artist"]) == key(src.title, src.artist)), None)
                playing = now - src.moved < src.timeout
                if native:
                    # Interpolate between clock changes, including whole-second displays.
                    seconds = src.seconds + (max(0., now - src.moved) * src.rate if playing else 0)
                    beat = seconds * src.bpm / 60
                else:
                    beat = src.beat + ((now - src.received) * (src.bpm or bpm) / 60 if playing else 0)
            else:
                song = next((s for s in songs if s["id"] == d.song), None)
                playing = d.playing and bool(song)
                beat = d.beat + (clock - d.anchor if playing else 0)
            cue = next((c for c in reversed(song["cues"]) if c["beat"] <= beat), None) if song else None
            rows.append(dict(song=song["id"] if song else "", playing=playing, beat=beat,
                             seconds=seconds if src.title else None, bpm=src.bpm if self.follow else None,
                             title=src.title if self.follow else "", artist=src.artist if self.follow else "", scene=cue["scene"] if cue and playing else None,
                             local=beat - cue["beat"] if cue else 0))
        return rows

