// DoStack's voice shortcut, held or tapped (ADR 0017). Registers one global hot key with Carbon
// (RegisterEventHotKey: no Accessibility or Input Monitoring permission, the same mechanism as
// `dostack hotkey`) and reports it on stdout, one word per line:
//   ready   the shortcut is registered
//   down    pressed
//   up      released (Carbon tells us; Electron's globalShortcut only reports presses)
//   taken   another app already has it; the helper exits
// Usage: dostack-hotkey <virtual key code> <carbon modifier mask>. It exits when stdin closes, so it never
// outlives the app.
import AppKit
import Carbon

setvbuf(stdout, nil, _IOLBF, 0)
// A terminal that started the app may close (SIGHUP to everything it started): the app is still running, so
// keep going. The helper ends when the app does (its stdin closes, below).
signal(SIGHUP, SIG_IGN)

func say(_ word: String) {
  print(word)
  fflush(stdout)
}

let args = CommandLine.arguments
guard args.count == 3, let keyCode = UInt32(args[1]), let modifiers = UInt32(args[2]) else {
  FileHandle.standardError.write("usage: dostack-hotkey <keyCode> <modifiers>\n".data(using: .utf8)!)
  exit(2)
}

var types = [
  EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
  EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased)),
]
let handler: EventHandlerUPP = { _, event, _ in
  say(GetEventKind(event) == UInt32(kEventHotKeyPressed) ? "down" : "up")
  return noErr
}
InstallEventHandler(GetApplicationEventTarget(), handler, 2, &types, nil, nil)

var reference: EventHotKeyRef?
let id = EventHotKeyID(signature: OSType(0x4453_544B), id: 1)  // "DSTK"
// Exclusive: if another app (or `dostack hotkey`) has it, say so rather than both reacting to one press.
let status = RegisterEventHotKey(
  keyCode, modifiers, id, GetApplicationEventTarget(), OptionBits(kEventHotKeyExclusive), &reference)
if status != noErr {
  say("taken")
  exit(1)
}
say("ready")

// The app closed our stdin (it quit or crashed): unregister and go.
DispatchQueue.global().async {
  while readLine() != nil {}
  if let reference { UnregisterEventHotKey(reference) }
  exit(0)
}
// AppKit's run loop delivers Carbon hot key events. No Dock icon, never activates.
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
app.run()
