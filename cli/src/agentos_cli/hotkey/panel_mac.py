"""The launcher's panel on a Mac, in AppKit: a glass capsule under the menu bar, like a system notification.

Liquid Glass (`NSGlassEffectView`) on macOS 26 and later, the HUD material before that. It follows the
system's light or dark appearance, uses SF Pro and SF Symbols, and is a non-activating panel: it never takes
focus from the app people are in. Color only marks status (the symbol), as in the web app.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import AppKit
import objc
from Foundation import NSMakeRect, NSObject

from agentos_cli.hotkey.launcher import PanelState

WIDTH = 420
PADDING = 14
ICON = 34
GAP = 12
TOP_MARGIN = 10
_BARS = (0.55, 0.85, 1.0, 0.75, 0.5)

#: The symbol (and its color) for each tone when not listening.
_SYMBOLS = {
    "success": ("checkmark.circle.fill", "systemGreenColor"),
    "warning": ("hand.raised.fill", "systemOrangeColor"),
    "error": ("exclamationmark.circle.fill", "systemRedColor"),
    "normal": ("waveform", "secondaryLabelColor"),
}


class _Clicks(NSObject):  # type: ignore[misc]
    """Routes a click on the panel to Python (clicking it stops listening, like the shortcut)."""

    def initWithCallback_(self, callback: Callable[[], None]) -> Any:
        self = objc.super(_Clicks, self).init()
        if self is None:
            return None
        self.callback = callback
        return self

    def clicked_(self, _sender: Any) -> None:
        self.callback()


def _label(size: float, weight: float, color: Any, lines: int = 1) -> Any:
    field = AppKit.NSTextField.labelWithString_("")
    field.setFont_(AppKit.NSFont.systemFontOfSize_weight_(size, weight))
    field.setTextColor_(color)
    field.setLineBreakMode_(AppKit.NSLineBreakByTruncatingTail)
    field.setMaximumNumberOfLines_(lines)
    if lines > 1:  # labels are single-line until told otherwise
        field.setUsesSingleLineMode_(False)
        field.cell().setWraps_(True)
        field.cell().setLineBreakMode_(AppKit.NSLineBreakByWordWrapping)
    field.cell().setTruncatesLastVisibleLine_(True)
    return field


def _reduce_motion() -> bool:
    return bool(AppKit.NSWorkspace.sharedWorkspace().accessibilityDisplayShouldReduceMotion())


class MacPanel:
    def __init__(self, on_click: Callable[[], None]) -> None:
        self.last: PanelState | None = None
        self.shown = False
        style = AppKit.NSWindowStyleMaskBorderless | AppKit.NSWindowStyleMaskNonactivatingPanel
        panel = AppKit.NSPanel.alloc().initWithContentRect_styleMask_backing_defer_(
            NSMakeRect(0, 0, WIDTH, 64), style, AppKit.NSBackingStoreBuffered, False
        )
        panel.setLevel_(AppKit.NSStatusWindowLevel)
        panel.setOpaque_(False)
        panel.setBackgroundColor_(AppKit.NSColor.clearColor())
        panel.setHasShadow_(True)
        panel.setHidesOnDeactivate_(False)
        panel.setFloatingPanel_(True)
        panel.setBecomesKeyOnlyIfNeeded_(True)
        panel.setCollectionBehavior_(
            AppKit.NSWindowCollectionBehaviorCanJoinAllSpaces
            | AppKit.NSWindowCollectionBehaviorFullScreenAuxiliary
            | AppKit.NSWindowCollectionBehaviorStationary
            | AppKit.NSWindowCollectionBehaviorIgnoresCycle
        )
        self.panel = panel

        content = AppKit.NSView.alloc().initWithFrame_(NSMakeRect(0, 0, WIDTH, 64))
        glass_class = getattr(AppKit, "NSGlassEffectView", None)
        if glass_class is not None:  # Liquid Glass, macOS 26+
            surface = glass_class.alloc().initWithFrame_(NSMakeRect(0, 0, WIDTH, 64))
            surface.setContentView_(content)
        else:
            surface = AppKit.NSVisualEffectView.alloc().initWithFrame_(NSMakeRect(0, 0, WIDTH, 64))
            surface.setMaterial_(AppKit.NSVisualEffectMaterialHUDWindow)
            surface.setBlendingMode_(AppKit.NSVisualEffectBlendingModeBehindWindow)
            surface.setState_(AppKit.NSVisualEffectStateActive)
            surface.setWantsLayer_(True)
            surface.layer().setMasksToBounds_(True)
            surface.addSubview_(content)
        self.glass = glass_class is not None
        self.surface = surface
        self.content = content
        panel.setContentView_(surface)

        self.icon = AppKit.NSImageView.alloc().initWithFrame_(NSMakeRect(PADDING, 0, ICON, ICON))
        self.icon.setImageScaling_(AppKit.NSImageScaleProportionallyUpOrDown)
        content.addSubview_(self.icon)
        self.bars = []
        for _ in _BARS:
            bar = AppKit.NSView.alloc().initWithFrame_(NSMakeRect(0, 0, 3, 4))
            bar.setWantsLayer_(True)
            bar.layer().setCornerRadius_(1.5)
            content.addSubview_(bar)
            self.bars.append(bar)

        self.title = _label(13, AppKit.NSFontWeightSemibold, AppKit.NSColor.labelColor())
        self.detail = _label(12, AppKit.NSFontWeightRegular, AppKit.NSColor.secondaryLabelColor())
        self.detail.setAlignment_(AppKit.NSTextAlignmentRight)
        self.body = _label(13, AppKit.NSFontWeightRegular, AppKit.NSColor.labelColor(), lines=2)
        for view in (self.title, self.detail, self.body):
            content.addSubview_(view)

        self.clicks = _Clicks.alloc().initWithCallback_(on_click)
        gesture = AppKit.NSClickGestureRecognizer.alloc().initWithTarget_action_(self.clicks, "clicked:")
        content.addGestureRecognizer_(gesture)

    # ── drawing ──

    def render(self, state: PanelState) -> None:
        if state == self.last:
            return
        previous, self.last = self.last, state
        if not state.visible:
            if self.shown:
                self._hide()
            return
        self.title.setStringValue_(state.title)
        self.detail.setStringValue_(state.detail)
        self.body.setStringValue_(state.line)
        self.body.setTextColor_(
            AppKit.NSColor.secondaryLabelColor() if state.muted else AppKit.NSColor.labelColor()
        )
        if (
            previous is None
            or (previous.line, previous.title, previous.detail)
            != (
                state.line,
                state.title,
                state.detail,
            )
            or not self.shown
        ):
            self._layout()
        # After the layout: the meter and symbol are centered on the panel's height.
        # The live meter while listening, unless there's a status to show (an approval waiting, a result).
        self._accessory(state, state.mic == "listening" and state.tone == "normal")
        if not self.shown:
            self._show()

    def _accessory(self, state: PanelState, listening: bool) -> None:
        for bar in self.bars:
            bar.setHidden_(not listening)
        self.icon.setHidden_(listening)
        if listening:
            center_y = self.icon.frame().origin.y + ICON / 2
            color = AppKit.NSColor.labelColor().CGColor()
            for index, (bar, weight) in enumerate(zip(self.bars, _BARS, strict=True)):
                height = max(4.0, min(22.0, 22.0 * state.level * weight * 1.6))
                x = PADDING + 5 + index * 5
                bar.setFrame_(NSMakeRect(x, center_y - height / 2, 3, height))
                bar.layer().setBackgroundColor_(color)
            return
        name, color = ("mic", "secondaryLabelColor") if state.mic == "connecting" else _SYMBOLS[state.tone]
        image = AppKit.NSImage.imageWithSystemSymbolName_accessibilityDescription_(name, None)
        config = AppKit.NSImageSymbolConfiguration.configurationWithPointSize_weight_(
            20, AppKit.NSFontWeightMedium
        )
        self.icon.setImage_(image.imageWithSymbolConfiguration_(config) if image else None)
        self.icon.setContentTintColor_(getattr(AppKit.NSColor, color)())

    def _layout(self) -> None:
        text_x = PADDING + ICON + GAP
        text_width = WIDTH - text_x - PADDING
        self.body.setPreferredMaxLayoutWidth_(text_width)
        body_height = max(17.0, self.body.fittingSize().height)
        title_height = 17.0
        height = PADDING * 2 - 4 + title_height + 1 + body_height
        height = max(58.0, height)
        detail_width = min(150.0, self.detail.fittingSize().width + 2)
        top = height - PADDING + 2
        self.title.setFrame_(
            NSMakeRect(text_x, top - title_height, text_width - detail_width - 6, title_height)
        )
        self.detail.setFrame_(
            NSMakeRect(WIDTH - PADDING - detail_width, top - title_height, detail_width, title_height)
        )
        self.body.setFrame_(NSMakeRect(text_x, top - title_height - 1 - body_height, text_width, body_height))
        self.icon.setFrame_(NSMakeRect(PADDING, (height - ICON) / 2, ICON, ICON))
        # A capsule for one line of text, a rounded rectangle for two (like notifications).
        radius = height / 2 if body_height < 20 else 22.0
        if self.glass:
            self.surface.setCornerRadius_(radius)
        else:
            self.surface.layer().setCornerRadius_(radius)
        frame = self.panel.frame()
        self.content.setFrame_(NSMakeRect(0, 0, WIDTH, height))
        self.panel.setFrame_display_(NSMakeRect(frame.origin.x, frame.origin.y, WIDTH, height), True)
        if self.shown:
            self.panel.setFrameOrigin_(self._origin(height))

    def _origin(self, height: float) -> Any:
        screen = AppKit.NSScreen.mainScreen() or AppKit.NSScreen.screens()[0]
        visible = screen.visibleFrame()
        x = visible.origin.x + (visible.size.width - WIDTH) / 2
        y = visible.origin.y + visible.size.height - height - TOP_MARGIN
        return AppKit.NSMakePoint(x, y)

    def _show(self) -> None:
        self.shown = True
        height = self.panel.frame().size.height
        origin = self._origin(height)
        still = _reduce_motion()
        self.panel.setFrameOrigin_(origin if still else AppKit.NSMakePoint(origin.x, origin.y + 8))
        self.panel.setAlphaValue_(0.0)
        self.panel.orderFrontRegardless()  # shown without activating DoStack

        def animate(context: Any) -> None:
            context.setDuration_(0.22)
            self.panel.animator().setAlphaValue_(1.0)
            if not still:
                self.panel.animator().setFrameOrigin_(origin)

        AppKit.NSAnimationContext.runAnimationGroup_completionHandler_(animate, None)

    def _hide(self) -> None:
        self.shown = False

        def animate(context: Any) -> None:
            context.setDuration_(0.18)
            self.panel.animator().setAlphaValue_(0.0)

        def done() -> None:
            if not self.shown:
                self.panel.orderOut_(None)

        AppKit.NSAnimationContext.runAnimationGroup_completionHandler_(animate, done)


def background_app() -> Any:
    """The shared NSApplication, without a Dock icon or menu bar (an accessory app, like other helpers)."""
    app = AppKit.NSApplication.sharedApplication()
    app.setActivationPolicy_(AppKit.NSApplicationActivationPolicyAccessory)
    return app
