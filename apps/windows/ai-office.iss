; AI 비서실 윈도우 설치 파일 (Inno Setup 6)
; 비서실 웹앱을 Edge(없으면 Chrome)의 앱 창으로 연다. 구글 로그인과 알림이 그대로 되고,
; 화면과 기능은 웹앱을 따라 저절로 최신이 된다. 관리자 권한은 필요 없다.
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#define AppUrl "https://jinchaejapchae.github.io/ai-office-web/?app=windows"

[Setup]
AppId={{6E0B7B52-6C0D-4C39-9C7B-52B7E8D0A1F4}
AppName=AI 비서실
AppVersion={#AppVersion}
AppPublisher=AI 비서실
DefaultDirName={localappdata}\Programs\AI-Office
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
PrivilegesRequired=lowest
OutputBaseFilename=AI-Office-Windows-Setup
SetupIconFile=ai-office.ico
UninstallDisplayIcon={app}\ai-office.ico
UninstallDisplayName=AI 비서실
WizardStyle=modern
Compression=lzma2
SolidCompression=yes

[Languages]
Name: "ko"; MessagesFile: "compiler:Languages\Korean.isl"

[Tasks]
Name: "desktopicon"; Description: "바탕 화면에 아이콘 만들기"
Name: "autostart"; Description: "윈도우를 켤 때 비서실도 열기"; Flags: unchecked

[Files]
Source: "ai-office.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\AI 비서실"; Filename: "{code:Browser}"; Parameters: "--no-first-run --app=""{#AppUrl}"""; IconFilename: "{app}\ai-office.ico"
Name: "{userdesktop}\AI 비서실"; Filename: "{code:Browser}"; Parameters: "--no-first-run --app=""{#AppUrl}"""; IconFilename: "{app}\ai-office.ico"; Tasks: desktopicon
Name: "{userstartup}\AI 비서실"; Filename: "{code:Browser}"; Parameters: "--no-first-run --app=""{#AppUrl}"""; IconFilename: "{app}\ai-office.ico"; Tasks: autostart

[Run]
Filename: "{code:Browser}"; Parameters: "--no-first-run --app=""{#AppUrl}"""; Description: "AI 비서실 열기"; Flags: postinstall nowait skipifsilent

[Code]
var
  BrowserPath: String;

function FromAppPaths(Root: Integer; Exe: String): String;
begin
  Result := '';
  if RegQueryStringValue(Root, 'SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\' + Exe, '', Result) then
    Result := RemoveQuotes(Result);
  if not FileExists(Result) then
    Result := '';
end;

function FindBrowser(): String;
begin
  Result := FromAppPaths(HKLM, 'msedge.exe');
  if Result = '' then Result := FromAppPaths(HKCU, 'msedge.exe');
  if Result = '' then Result := FromAppPaths(HKLM, 'chrome.exe');
  if Result = '' then Result := FromAppPaths(HKCU, 'chrome.exe');
end;

function Browser(Param: String): String;
begin
  Result := BrowserPath;
end;

function InitializeSetup(): Boolean;
begin
  BrowserPath := FindBrowser();
  Result := BrowserPath <> '';
  if not Result then
    SuppressibleMsgBox('AI 비서실을 열 Microsoft Edge나 Chrome을 찾지 못했습니다. 둘 중 하나를 설치한 뒤 다시 실행해 주세요.', mbError, MB_OK, IDOK);
end;
