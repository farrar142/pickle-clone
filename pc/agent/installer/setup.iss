; 설치 파일 `pickle-setup.exe`(명세 08 §4). 깔고 지우는 일은 `install.ps1`·`uninstall.ps1` 이 하고,
; 여기는 그것을 싸서 「앱 제거」 목록에 올린다. `build-setup.ps1` 이 컴파일한다.
[Setup]
AppId={{7D0C5F0E-3B2A-4C8E-9E57-1A6B2C4D9F10}
AppName=피클 PC
AppVersion={#Version}
AppPublisher=pickle-clone
DefaultDirName={localappdata}\Pickle
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
; 32비트로 돌면 `System32` 가 `SysWOW64` 로 바뀌어 `install.ps1` 이 `conhost.exe` 를 못 찾는다. 담는 `node.exe` 도 64비트다.
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallFilesDir={app}\uninstaller
UninstallDisplayName=피클 PC
OutputDir={#Out}
OutputBaseFilename=pickle-setup
Compression=lzma2
SolidCompression=yes
CloseApplications=no
WizardStyle=modern

#if FileExists(CompilerPath + "Languages\Korean.isl")
[Languages]
Name: "ko"; MessagesFile: "compiler:Languages\Korean.isl"
#endif

[Files]
Source: "{#Payload}\*"; DestDir: "{tmp}\payload"; Flags: recursesubdirs createallsubdirs deleteafterinstall

[Run]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\login-env.ps1"" -Guide"; WorkingDir: "{app}"; Description: "확장 넣고 등록하기"; Flags: postinstall nowait skipifsilent runhidden

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\uninstall.ps1"" -Quiet -FromSetup"; Flags: runhidden; RunOnceId: "pickle"

[UninstallDelete]
Type: dirifempty; Name: "{app}"

[Code]
var
  Failed: Boolean;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Code: Integer;
  Log: String;
begin
  if CurStep <> ssPostInstall then exit;
  Log := ExpandConstant('{%TEMP}\pickle-setup.log');
  Failed := not Exec(ExpandConstant('{cmd}'), '/S /C ""' + ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe') + '" -NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{tmp}\payload\install.ps1') + '" -NoRegister -NoOpen > "' + Log + '" 2>&1"', '', SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0);
  if Failed then
    SuppressibleMsgBox('설치하지 못했어요. 기록: ' + Log, mbCriticalError, MB_OK, IDOK);
end;

function GetCustomSetupExitCode: Integer;
begin
  if Failed then Result := 1 else Result := 0;
end;
