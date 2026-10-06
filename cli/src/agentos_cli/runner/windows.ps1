# DoStack's desktop actions on Windows (ADR 0015), run by Windows PowerShell 5.1.
#
# The worker runs apps/worker/src/capabilities/desktop/windows.ps1 and the local runner its byte-for-byte
# copy cli/src/agentos_cli/runner/windows.ps1 (tests compare them): change one, copy it to the other.
#
# The action and its values arrive in environment variables (DOSTACK_ACTION, DOSTACK_ARG_1, ...), never
# spliced into the script, so they can't change what it does. Messages meant for people start with
# "DOSTACK: " on stderr; output on success is the result.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

function Fail([string]$Message) { throw "DOSTACK: $Message" }

# Names people say (including Mac apps with a Windows counterpart) -> the app's name on Windows.
$Aliases = @{
  'vs code' = 'Visual Studio Code'; 'vscode' = 'Visual Studio Code'; 'code' = 'Visual Studio Code'
  'chrome' = 'Google Chrome'; 'edge' = 'Microsoft Edge'; 'brave' = 'Brave Browser'
  'finder' = 'File Explorer'; 'explorer' = 'File Explorer'; 'files' = 'File Explorer'
  'iterm' = 'Terminal'; 'windows terminal' = 'Terminal'; 'textedit' = 'Notepad'
  'notes' = 'Sticky Notes'; 'reminders' = 'Microsoft To Do'; 'to do' = 'Microsoft To Do'
  'music' = 'Media Player'; 'apple music' = 'Media Player'; 'mail' = 'Outlook'
  'system settings' = 'Settings'; 'system preferences' = 'Settings'; 'preview' = 'Photos'
  'microsoft word' = 'Word'; 'microsoft excel' = 'Excel'; 'microsoft powerpoint' = 'PowerPoint'
}
$MacOnly = @('safari', 'xcode', 'facetime', 'imessage')

# Programs to try first for well-known apps (on PATH, registered under App Paths, or a full path).
$Programs = @{
  'Visual Studio Code' = @("$env:LOCALAPPDATA\Programs\Microsoft VS Code\Code.exe", "$env:ProgramFiles\Microsoft VS Code\Code.exe")
  'Google Chrome' = @('chrome.exe'); 'Microsoft Edge' = @('msedge.exe'); 'Firefox' = @('firefox.exe')
  'Brave Browser' = @('brave.exe'); 'File Explorer' = @('explorer.exe'); 'Notepad' = @('notepad.exe')
  'Paint' = @('mspaint.exe'); 'Calculator' = @('calc.exe'); 'Terminal' = @('wt.exe')
  'Command Prompt' = @('cmd.exe'); 'PowerShell' = @('powershell.exe'); 'Word' = @('winword.exe')
  'Excel' = @('excel.exe'); 'PowerPoint' = @('powerpnt.exe'); 'Outlook' = @('outlook.exe')
}

function Find-Program([string]$Program) {
  if ([System.IO.Path]::IsPathRooted($Program)) {
    if (Test-Path -LiteralPath $Program -PathType Leaf) { return $Program }
    return $null
  }
  $command = Get-Command -Name $Program -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  # Only real programs: arguments given to .cmd/.bat files would pass through cmd.exe's parser.
  if ($command -and $command.Source -match '\.exe$') { return $command.Source }
  foreach ($hive in 'HKCU:', 'HKLM:') {
    $key = "$hive\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\$Program"
    if (Test-Path -LiteralPath $key) {
      $value = (Get-Item -LiteralPath $key).GetValue('')
      if ($value) { return $value.Trim('"') }
    }
  }
  return $null
}

function Get-Shortcuts {
  foreach ($folder in [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('CommonPrograms')) {
    if ($folder -and (Test-Path -LiteralPath $folder)) {
      Get-ChildItem -LiteralPath $folder -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue |
        Where-Object { $_.BaseName -notmatch 'uninstall' }
    }
  }
}

# A Start menu shortcut's program when it is a plain .exe without arguments; otherwise the shortcut itself.
function Resolve-Shortcut([string]$Link) {
  try {
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($Link)
    $target = $shortcut.TargetPath
    if (-not $shortcut.Arguments -and $target -match '\.exe$' -and (Test-Path -LiteralPath $target)) { return $target }
  } catch { }
  return $Link
}

function Select-ByName($Items, [string]$Property, [string]$Wanted) {
  $exact = $Items | Where-Object { $_.$Property -eq $Wanted } | Select-Object -First 1
  if ($exact) { return $exact }
  $Items | Where-Object { $_.$Property -and $_.$Property.StartsWith($Wanted, [System.StringComparison]::OrdinalIgnoreCase) } |
    Sort-Object { $_.$Property.Length } | Select-Object -First 1
}

# An app by name: well-known programs, then the Start menu, then Store apps, then <name>.exe.
function Find-App([string]$Name) {
  $Name = $Name.Trim()
  if ($MacOnly -contains $Name) { Fail "$Name is a Mac app, so it isn't available on this Windows PC." }
  $wanted = if ($Aliases.ContainsKey($Name)) { $Aliases[$Name] } else { $Name }
  if ($Programs.ContainsKey($wanted)) {
    foreach ($program in $Programs[$wanted]) {
      $path = Find-Program $program
      if ($path) { return @{ Name = $wanted; Path = $path } }
    }
  }
  $link = Select-ByName @(Get-Shortcuts) 'BaseName' $wanted
  if ($link) { return @{ Name = $link.BaseName; Path = (Resolve-Shortcut $link.FullName) } }
  if (Get-Command -Name 'Get-StartApps' -ErrorAction SilentlyContinue) {
    $app = Select-ByName @(Get-StartApps) 'Name' $wanted
    if ($app) { return @{ Name = $app.Name; AppId = $app.AppID } }
  }
  $path = Find-Program (($wanted -replace '[^\w.-]', '') + '.exe')
  if ($path) { return @{ Name = $wanted; Path = $path } }
  Fail "Couldn't find an app called $Name on this PC. Use its name as it appears in the Start menu."
}

function Start-App($App, [string]$Argument) {
  if ($App.AppId) {
    if ($Argument) { Fail "$($App.Name) can't be handed a file or link to open. Pick another app." }
    Start-Process -FilePath 'explorer.exe' -ArgumentList ('"shell:AppsFolder\' + $App.AppId + '"')
  } elseif ($Argument) {
    # Callers refuse values containing quotes, so the argument stays one argument.
    Start-Process -FilePath $App.Path -ArgumentList ('"' + $Argument + '"')
  } else {
    Start-Process -FilePath $App.Path
  }
}

function Open-App([string]$Name) {
  $app = Find-App $Name
  if ($app.Path -match '\.exe$' -and $app.Path -notmatch '\\explorer\.exe$') {
    # Already open: bring its window to the front instead of starting another copy.
    # Elevated processes can't be inspected; reading their path throws, so they don't count.
    $running = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } |
      Where-Object { try { $_.Path -eq $app.Path } catch { $false } } | Select-Object -First 1
    if ($running -and (New-Object -ComObject WScript.Shell).AppActivate($running.Id)) { return $app.Name }
  }
  Start-App $app ''
  $app.Name
}

function Get-OpenApps {
  $names = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object {
    $description = try { $_.Description } catch { $null }
    if ($_.ProcessName -eq 'ApplicationFrameHost') { $_.MainWindowTitle }
    elseif ($description) { $description }
    else { $_.ProcessName }
  }
  ($names | Sort-Object -Unique) -join "`n"
}

function Set-SoundVolume([string]$Mode, [int]$Amount) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace DoStack {
  [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr notify);
    int UnregisterControlChangeNotify(IntPtr notify);
    int GetChannelCount(out uint count);
    int SetMasterVolumeLevel(float level, Guid context);
    int SetMasterVolumeLevelScalar(float level, Guid context);
    int GetMasterVolumeLevel(out float level);
    int GetMasterVolumeLevelScalar(out float level);
    int SetChannelVolumeLevel(uint channel, float level, Guid context);
    int SetChannelVolumeLevelScalar(uint channel, float level, Guid context);
    int GetChannelVolumeLevel(uint channel, out float level);
    int GetChannelVolumeLevelScalar(uint channel, out float level);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid context);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }
  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    int Activate(ref Guid id, int context, IntPtr parameters, out IAudioEndpointVolume endpoint);
  }
  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int flow, int mask, out IntPtr devices);
    int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
  }
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  class MMDeviceEnumerator { }
  public static class Audio {
    static IAudioEndpointVolume Endpoint() {
      IMMDeviceEnumerator enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
      IMMDevice device;
      Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(0, 1, out device));
      Guid id = typeof(IAudioEndpointVolume).GUID;
      IAudioEndpointVolume endpoint;
      Marshal.ThrowExceptionForHR(device.Activate(ref id, 23, IntPtr.Zero, out endpoint));
      return endpoint;
    }
    public static float GetVolume() {
      float level;
      Marshal.ThrowExceptionForHR(Endpoint().GetMasterVolumeLevelScalar(out level));
      return level;
    }
    public static void SetVolume(float level) {
      Marshal.ThrowExceptionForHR(Endpoint().SetMasterVolumeLevelScalar(level, Guid.Empty));
    }
    public static void SetMute(bool mute) {
      Marshal.ThrowExceptionForHR(Endpoint().SetMute(mute, Guid.Empty));
    }
  }
}
'@
  if ($Mode -eq 'mute') {
    [DoStack.Audio]::SetMute($true)
    return 'muted'
  }
  if ($Mode -eq 'unmute') {
    [DoStack.Audio]::SetMute($false)
  } else {
    $current = [int][Math]::Round([DoStack.Audio]::GetVolume() * 100)
    $target = switch ($Mode) { 'set' { $Amount } 'louder' { $current + $Amount } default { $current - $Amount } }
    $target = [Math]::Max(0, [Math]::Min(100, $target))
    [DoStack.Audio]::SetVolume($target / 100)
    if ($target -gt 0) { [DoStack.Audio]::SetMute($false) }
  }
  [string][int][Math]::Round([DoStack.Audio]::GetVolume() * 100)
}

function Open-Url([string]$Url, [string]$Browser) {
  if ($Url -notmatch '^https?://' -or $Url -match '["\s]') { Fail 'Only http(s) links can be opened.' }
  if (-not $Browser -or $Browser -eq 'default') {
    Start-Process -FilePath $Url
  } else {
    Start-App (Find-App $Browser) $Url
  }
}

function Open-Path([string]$Path, [string]$App) {
  if ($Path -match '"' -or -not (Test-Path -LiteralPath $Path)) { Fail "That file or folder doesn't exist." }
  if ($App) { Start-App (Find-App $App) $Path } else { Invoke-Item -LiteralPath $Path }
}

try {
  switch ($env:DOSTACK_ACTION) {
    'list_apps' { Get-OpenApps }
    'open_app' { Open-App $env:DOSTACK_ARG_1 }
    'volume' { Set-SoundVolume $env:DOSTACK_ARG_1 ([int]$env:DOSTACK_ARG_2) }
    'open_url' { Open-Url $env:DOSTACK_ARG_1 $env:DOSTACK_ARG_2 }
    'open_path' { Open-Path $env:DOSTACK_ARG_1 $env:DOSTACK_ARG_2 }
    default { Fail 'Unknown desktop action.' }
  }
} catch {
  $message = $_.Exception.Message
  if (-not $message.StartsWith('DOSTACK: ')) { $message = 'DOSTACK: Windows reported: ' + ($message -split "`n")[0] }
  [Console]::Error.WriteLine($message)
  exit 1
}
