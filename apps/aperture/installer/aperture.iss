#ifndef AppVersion
  #define AppVersion ReadIni(SourcePath + "..\Cargo.toml", "package", "version", "")
#endif
#ifndef SourceExe
  #define SourceExe "..\target\release\aperture.exe"
#endif
#define RunKey "Software\Microsoft\Windows\CurrentVersion\Run"

[Setup]
AppId={{C3359ED7-7E48-4DD5-8F23-B98E86029849}
AppName=Aperture
AppVersion={#AppVersion}
AppPublisher=Hezaerd
PrivilegesRequired=lowest
DefaultDirName={localappdata}\Programs\Aperture
DisableDirPage=yes
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
Compression=lzma2
SolidCompression=yes
OutputDir=..\dist
OutputBaseFilename=aperture-{#AppVersion}-setup
SetupIconFile=..\assets\brand\aperture.ico
UninstallDisplayIcon={app}\aperture.exe

[Files]
Source: "{#SourceExe}"; DestDir: "{app}"; DestName: "aperture.exe"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\Aperture"; Filename: "{app}\aperture.exe"

[Tasks]
Name: "autostart"; Description: "Start Aperture when I sign in"

[Registry]
Root: HKCU; Subkey: "{#RunKey}"; ValueType: string; ValueName: "Aperture"; ValueData: """{app}\aperture.exe"""; Tasks: autostart

[Run]
Filename: "{app}\aperture.exe"; Description: "Launch Aperture"; Flags: nowait postinstall skipifsilent
Filename: "{app}\aperture.exe"; Flags: nowait skipifnotsilent; Check: ShouldRestartAperture

[Code]
const
  ApertureMutex = 'Local\Hezaerd.Aperture';

var
  RestartAperture: Boolean;

procedure StopAperture(const Exe: String);
var
  ResultCode: Integer;
begin
  Exec(Exe, '--quit', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  if CheckForMutexes(ApertureMutex) then
    Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /IM aperture.exe', '', SW_HIDE,
      ewWaitUntilTerminated, ResultCode);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  RestartAperture := FileExists(ExpandConstant('{app}\aperture.exe')) and
    CheckForMutexes(ApertureMutex);
  ExtractTemporaryFile('aperture.exe');
  StopAperture(ExpandConstant('{tmp}\aperture.exe'));
  Result := '';
end;

function ShouldRestartAperture(): Boolean;
begin
  Result := RestartAperture;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  RunValue: String;
begin
  if CurUninstallStep = usUninstall then
  begin
    StopAperture(ExpandConstant('{app}\aperture.exe'));
    if RegQueryStringValue(HKCU, '{#RunKey}', 'Aperture', RunValue) and
      (RunValue = ExpandConstant('"{app}\aperture.exe"')) then
      RegDeleteValue(HKCU, '{#RunKey}', 'Aperture');
  end;
end;
