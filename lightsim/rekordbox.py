"""Read the two Performance deck displays through native accessibility APIs."""
from __future__ import annotations

import logging
import re
import sys
import threading
import time
from dataclasses import dataclass

_TIMER = re.compile(r"(-?)(\d{1,3}):([0-5]\d)([.,]\d{1,3})?$")
_BPM = re.compile(r"(\d{2,3}(?:[.,]\d{1,3})?)\s*(?:bpm)?$", re.I)
_IDLE = "Waiting for Rekordbox"
_LAYOUT = "Open the two-deck Performance view with track information visible"


@dataclass(frozen=True)
class Reading:
    title: str
    artist: str
    bpm: float
    seconds: float
    resolution: float


def parse(fields, used=None):
    """Fields are (accessible text, horizontal position as a fraction of window)."""
    values = [name.strip().replace("−", "-") for name, _ in fields]
    matches = []
    for i, value in enumerate(values):
        remaining = _TIMER.fullmatch(value)
        if not remaining or not remaining[1] or i < 4:
            continue
        # The key normally follows BPM. Some views omit it.
        bpm_at = i - 2
        bpm = _BPM.fullmatch(values[bpm_at])
        if not bpm:
            bpm_at = i - 1
            bpm = _BPM.fullmatch(values[bpm_at])
        if not bpm:
            continue
        speed = float(bpm[1].replace(",", "."))
        if not 20 <= speed <= 400:
            continue
        title, artist = values[bpm_at-2:bpm_at]
        if not title or _TIMER.fullmatch(title) or _TIMER.fullmatch(artist):
            continue
        for j in range(i+1, min(len(values), i+4)):
            elapsed = _TIMER.fullmatch(values[j])
            if not elapsed or elapsed[1]:
                continue
            frac = elapsed[4]
            if not frac and j+1 < len(values) and re.fullmatch(r"[.,]?\d{1,2}", values[j+1]):
                frac = "." + values[j+1].lstrip(".,")
            seconds = int(elapsed[2])*60 + int(elapsed[3])
            if frac:
                seconds += float(frac.replace(",", "."))
            reading = Reading(title[:256], artist[:256], speed, seconds, 10.**(1-len(frac)) if frac else 1.)
            x = fields[i][1]
            matches.append((x if x is not None else fields[bpm_at-2][1], reading))
            if used is not None:
                used.update(range(bpm_at-2, min(j+2, len(fields))))
            break
    decks = [None, None]
    if len(matches) == 2:
        # Some layouts expose no screen coordinates. Tree order is then A, B.
        if all(x is not None for x, _ in matches):
            matches.sort(key=lambda item: item[0])
        return [r for _, r in matches]
    if len(matches) == 1:
        x, reading = matches[0]
        decks[int(x is not None and x >= .5)] = reading
    return decks


class DisplayReader:
    """Refresh discovery periodically. Poll only deck labels between scans."""
    cached = ()
    refresh = 0.

    def read(self):
        now = time.perf_counter()
        if self.cached and now < self.refresh:
            try:
                rows = parse([(self.name(node), x) for node, x in self.cached])
                if sum(bool(row) for row in rows) == self.count:
                    return rows
            except Exception:
                pass  # Window closed or controls replaced. Rediscover below.
        self.cached = ()
        window = self.window()
        if window is None:
            return None
        labels = self.fields(window)
        used = set()
        rows = parse([(value, x) for _, value, x in labels], used)
        self.count = sum(bool(row) for row in rows)
        if self.count:
            self.cached = [(labels[i][0], labels[i][2]) for i in sorted(used)]
            self.refresh = now + (3 if self.count == 2 else 1)
        return rows


class WindowsReader(DisplayReader):
    @staticmethod
    def name(node):
        return node.Current.Name or ""

    def __init__(self):
        import clr
        from System.Runtime.InteropServices import RuntimeEnvironment
        from pathlib import Path
        wpf = Path(RuntimeEnvironment.GetRuntimeDirectory()) / "WPF"
        for name in ("WindowsBase", "UIAutomationTypes", "UIAutomationClient"):
            clr.AddReference(str(wpf / (name + ".dll")))
        from System.Windows.Automation import AutomationElement, ControlType, PropertyCondition
        self.text = PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text)

    def window(self):
        from System.Diagnostics import Process
        from System.Windows.Automation import AutomationElement
        for app in Process.GetProcessesByName("rekordbox"):
            try:
                handle = app.MainWindowHandle
                if handle.ToInt64():
                    return AutomationElement.FromHandle(handle)
            finally:
                app.Dispose()
        return None

    def fields(self, window):
        from System.Windows.Automation import AutomationElement, CacheRequest, TreeScope
        bounds = window.Current.BoundingRectangle
        request = CacheRequest()
        request.Add(AutomationElement.NameProperty)
        request.Add(AutomationElement.BoundingRectangleProperty)
        scope = request.Activate()
        try:
            nodes = window.FindAll(TreeScope.Descendants, self.text)
        finally:
            scope.Dispose()
        fields = []
        for node in nodes:
            cached = node.Cached
            rect = cached.BoundingRectangle
            x = (rect.Left-bounds.Left)/bounds.Width if bounds.Width and not rect.IsEmpty else None
            if cached.Name:
                fields.append((node, cached.Name, x))
        return fields


class MacReader(DisplayReader):
    def name(self, node):
        return str(self.attr(node, "AXValue") or self.attr(node, "AXTitle") or "")

    def __init__(self):
        import ApplicationServices as ax
        self.ax = ax

    def attr(self, node, key):
        error, result = self.ax.AXUIElementCopyAttributeValue(node, key, None)
        return None if error else result

    def window(self):
        from AppKit import NSRunningApplication
        apps = NSRunningApplication.runningApplicationsWithBundleIdentifier_("com.pioneerdj.rekordboxdj")
        if not apps:
            return None
        if not self.ax.AXIsProcessTrusted():
            raise PermissionError("Allow LightingSim in macOS Privacy & Security → Accessibility")
        app = self.ax.AXUIElementCreateApplication(apps[0].processIdentifier())
        self.ax.AXUIElementSetMessagingTimeout(app, .25)
        return self.attr(app, "AXMainWindow")

    def fields(self, window):
        ax = self.ax

        def coordinate(node, key, kind):
            v = self.attr(node, key)
            if v is not None:
                ok, point = ax.AXValueGetValue(v, kind, None)
                if ok:
                    return point[0]
            return None

        left = coordinate(window, "AXPosition", ax.kAXValueCGPointType)
        width = coordinate(window, "AXSize", ax.kAXValueCGSizeType)
        stack, fields = [window], []
        for _ in range(2500):
            if not stack:
                break
            node = stack.pop()
            role = self.attr(node, "AXRole")
            if role == "AXStaticText":
                value = self.name(node)
                if value:
                    x = coordinate(node, "AXPosition", ax.kAXValueCGPointType)
                    fields.append((node, value, (x-left)/width if x is not None and left is not None and width else None))
            elif role not in ("AXTable", "AXOutline", "AXList", "AXMenu"):
                stack.extend(reversed(self.attr(node, "AXChildren") or []))
        return fields


class Monitor(threading.Thread):
    """Keep OS calls and stalls off the engine and web server threads."""
    def __init__(self, engine):
        super().__init__(daemon=True, name="rekordbox-displays")
        self.engine = engine
        self.stop_event = threading.Event()

    def run(self):
        reader = None
        logged = False
        while not self.stop_event.is_set():
            mixer = self.engine.mixer
            if mixer.source != "rekordbox":
                self.stop_event.wait(.3)
                continue
            start = time.perf_counter()
            readings, message = [None, None], _IDLE
            try:
                if reader is None and sys.platform == "win32":
                    import psutil
                    if not any((p.info["name"] or "").lower() == "rekordbox.exe"
                               for p in psutil.process_iter(["name"])):
                        self.stop_event.wait(1)
                        continue
                if reader is None:
                    reader = WindowsReader() if sys.platform == "win32" else MacReader()
                if sys.platform == "darwin":
                    import objc
                    with objc.autorelease_pool():
                        result = reader.read()
                else:
                    result = reader.read()
                if result is not None:
                    readings = result
                    message = "Reading Rekordbox · Beat positions estimated from elapsed time and BPM" if any(readings) else _LAYOUT
                logged = False
            except PermissionError as exc:
                message = str(exc)
            except Exception:
                if not logged:
                    logging.exception("Rekordbox display unavailable")
                    logged = True
                message = "Cannot read Rekordbox · Retrying"
                reader = None
            now = time.perf_counter()
            with self.engine.lock:
                if mixer.source == "rekordbox":
                    mixer.update_display(readings, now, message)
            self.stop_event.wait(max(.04, (.15 if any(readings) else 1.) - (now-start)))

