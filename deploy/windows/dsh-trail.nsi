; dsh-trail - Windows installer (NSIS).
;
; Per-user install: no administrator prompt, lands in %LOCALAPPDATA%\Programs,
; adds itself to the user PATH, and registers a normal "Apps & features" entry
; so it can be removed the way Windows users expect.
;
; Build (CI does this):
;   makensis /DVERSION=0.4.0 /DSRCDIR=<dir with dsh-trail.exe> deploy\windows\dsh-trail.nsi

Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "StrFunc.nsh"
${StrStr}

!ifndef VERSION
  !define VERSION "0.0.0"
!endif
!ifndef SRCDIR
  !define SRCDIR "."
!endif
!ifndef OUTFILE
  !define OUTFILE "dsh-trail-win32-x64-setup.exe"
!endif

!define APPNAME "dsh-trail"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\dsh-trail"
!define APP_KEY "Software\dsh-trail"

Name "${APPNAME} ${VERSION}"
BrandingText "${APPNAME}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\${APPNAME}"
InstallDirRegKey HKCU "${APP_KEY}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ShowInstDetails show
ShowUninstDetails show

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

; Append the install directory to the *user* PATH. The value we found is kept in
; the registry so the uninstaller can put it back byte for byte instead of
; trying to surgically remove one entry from a string the user may have edited.
Function AddToUserPath
  ReadRegStr $0 HKCU "Environment" "Path"
  ${StrStr} $1 "$0" "$INSTDIR"
  ${IfNot} $1 == ""
    DetailPrint "PATH already contains $INSTDIR"
    Return
  ${EndIf}
  WriteRegStr HKCU "${APP_KEY}" "PrevPath" "$0"
  ${If} $0 == ""
    WriteRegStr HKCU "Environment" "Path" "$INSTDIR"
  ${Else}
    WriteRegStr HKCU "Environment" "Path" "$0;$INSTDIR"
  ${EndIf}
  DetailPrint "PATH  + $INSTDIR"
FunctionEnd

Function BroadcastEnvironmentChange
  ; Ask Explorer to re-read the environment so new shells see the new PATH.
  System::Call 'user32::SendMessageTimeoutW(i 0xffff, i 0x001A, i 0, w "Environment", i 0, i 5000, *i .r0)'
FunctionEnd

Function .onInstSuccess
  ; Nothing: the finish page tells the user to open a new terminal.
FunctionEnd

Section "dsh-trail" SecMain
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File "${SRCDIR}\dsh-trail.exe"
  File "${SRCDIR}\config.example.toml"
  File "${SRCDIR}\LICENSE"

  WriteRegStr HKCU "${APP_KEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${APP_KEY}" "Version" "${VERSION}"

  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateDirectory "$SMPROGRAMS\dsh-trail"
  CreateShortcut "$SMPROGRAMS\dsh-trail\dsh-trail.lnk" "$INSTDIR\dsh-trail.exe" "" "$INSTDIR\dsh-trail.exe" 0
  CreateShortcut "$SMPROGRAMS\dsh-trail\Uninstall dsh-trail.lnk" "$INSTDIR\uninstall.exe"

  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APPNAME} ${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "Icstick"
  WriteRegStr HKCU "${UNINST_KEY}" "URLInfoAbout" "https://github.com/Icstick/dsh-trail"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\dsh-trail.exe"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1

  Call AddToUserPath
  Call BroadcastEnvironmentChange
SectionEnd

Function un.BroadcastEnvironmentChange
  System::Call 'user32::SendMessageTimeoutW(i 0xffff, i 0x001A, i 0, w "Environment", i 0, i 5000, *i .r0)'
FunctionEnd

Section "Uninstall"
  Delete "$INSTDIR\dsh-trail.exe"
  Delete "$INSTDIR\config.example.toml"
  Delete "$INSTDIR\LICENSE"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"

  Delete "$SMPROGRAMS\dsh-trail\dsh-trail.lnk"
  Delete "$SMPROGRAMS\dsh-trail\Uninstall dsh-trail.lnk"
  RMDir "$SMPROGRAMS\dsh-trail"

  ; Restore PATH only if it still looks exactly like what we wrote. If the user
  ; has edited PATH since, leaving it alone is the smaller surprise.
  ReadRegStr $0 HKCU "Environment" "Path"
  ReadRegStr $1 HKCU "${APP_KEY}" "PrevPath"
  ; Build the expected value in a variable: a ';' written directly inside a
  ; LogicLib condition starts a comment and silently truncates the comparison.
  StrCpy $2 "$1;$INSTDIR"
  ${If} $0 == $2
    WriteRegStr HKCU "Environment" "Path" "$1"
  ${ElseIf} $0 == "$INSTDIR"
    DeleteRegValue HKCU "Environment" "Path"
  ${Else}
    DetailPrint "PATH was edited after install; leaving it as it is."
  ${EndIf}
  Call un.BroadcastEnvironmentChange

  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "${APP_KEY}"
SectionEnd
