; tools/package-release.ps1 compiles this. It gives Version, Number, Bundle, Manifests and Out.

#define Host "com.blood_dm.host"
#define RunKey "Software\Microsoft\Windows\CurrentVersion\Run"
#define Guide "https://github.com/D9theCoder/blood-dm/blob/main/docs/install.md"

[Setup]
AppId={{6E0B8C0E-6C8B-4B1B-9D53-7A1F4A2B9C61}
AppName=blood-dm
AppVersion={#Version}
AppVerName=blood-dm {#Version}
AppPublisher=blood-dm
AppPublisherURL=https://github.com/D9theCoder/blood-dm
AppUpdatesURL=https://github.com/D9theCoder/blood-dm/releases/latest
VersionInfoVersion={#Number}
; The same folder as install.ps1, so that this setup updates such an installation.
DefaultDirName={localappdata}\Programs\blood-dm
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
AppMutex=blood-dm-instance
SetupIconFile=..\assets\blood-dm.ico
UninstallDisplayIcon={app}\blood-dm.exe
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
OutputDir={#Out}
OutputBaseFilename=blood-dm-setup-x64

[Tasks]
Name: desktopicon; Description: "{cm:CreateDesktopIcon}"; Flags: unchecked

[InstallDelete]
; Chrome loads this folder as it is, so files of an older version must not stay.
Type: filesandordirs; Name: "{app}\extension"
Type: files; Name: "{app}\fonts\OpenMonoKinky-Regular.ttf"

[Files]
Source: "{#Bundle}\*"; Excludes: "install.ps1,README.txt"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion
Source: "{#Manifests}\*"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\blood-dm"; Filename: "{app}\blood-dm.exe"; WorkingDir: "{app}"
Name: "{userdesktop}\blood-dm"; Filename: "{app}\blood-dm.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Registry]
; [Code] removes these keys.
Root: HKCU; Subkey: "Software\Google\Chrome\NativeMessagingHosts\{#Host}"; ValueType: string; ValueData: "{app}\{#Host}.json"
Root: HKCU; Subkey: "Software\Microsoft\Edge\NativeMessagingHosts\{#Host}"; ValueType: string; ValueData: "{app}\{#Host}.json"
Root: HKCU; Subkey: "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\{#Host}"; ValueType: string; ValueData: "{app}\{#Host}.json"
Root: HKCU; Subkey: "Software\Mozilla\NativeMessagingHosts\{#Host}"; ValueType: string; ValueData: "{app}\{#Host}.firefox.json"

[Run]
Filename: "{app}\blood-dm.exe"; Description: "{cm:LaunchProgram,blood-dm}"; Flags: postinstall nowait skipifsilent
Filename: "{app}\blood-dm.exe"; Flags: postinstall nowait; Check: ShouldRestart
Filename: "{#Guide}#browser-extension"; Description: "Show how to add the extension to your browser"; Flags: postinstall shellexec nowait skipifsilent

[Code]
function ShouldRestart: Boolean;
begin
  Result := ExpandConstant('{param:RESTARTAPP|0}') = '1';
end;

{ The app starts this setup to update itself. Version 1.0.0 did so before its own end, while it still saved its downloads.
  This runs before the check for AppMutex, which would end a silent setup at once. }
function InitializeSetup: Boolean;
var
  Waited: Integer;
begin
  Result := True;
  Waited := 0;
  while ShouldRestart and (Waited < 150) and CheckForMutexes('{#SetupSetting("AppMutex")}') do
  begin
    Sleep(100);
    Waited := Waited + 1;
  end;
end;

{ Another copy of blood-dm can have registered itself after this one. }
procedure RemoveHost(Browser, Manifest: String);
var
  Key, Value: String;
begin
  Key := 'Software\' + Browser + '\NativeMessagingHosts\{#Host}';
  if RegQueryStringValue(HKCU, Key, '', Value) and (CompareText(Value, ExpandConstant('{app}\') + Manifest) = 0) then
    RegDeleteKeyIncludingSubkeys(HKCU, Key);
end;

{ The switch in the settings of the app writes this one. }
procedure RemoveStartup;
var
  Value, Own: String;
begin
  Own := '"' + ExpandConstant('{app}\blood-dm.exe') + '"';
  if RegQueryStringValue(HKCU, '{#RunKey}', 'blood-dm', Value) and (CompareText(Copy(Value, 1, Length(Own)), Own) = 0) then
    RegDeleteValue(HKCU, '{#RunKey}', 'blood-dm');
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep <> usUninstall then Exit;
  RemoveHost('Google\Chrome', '{#Host}.json');
  RemoveHost('Microsoft\Edge', '{#Host}.json');
  RemoveHost('BraveSoftware\Brave-Browser', '{#Host}.json');
  RemoveHost('Mozilla', '{#Host}.firefox.json');
  RemoveStartup;
end;
