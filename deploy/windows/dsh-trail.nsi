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

; Registry value types (winnt.h). HKCU\Environment\Path is usually
; REG_EXPAND_SZ and carries references such as "%LOCALAPPDATA%\agy\bin";
; writing it back as REG_SZ freezes those into literal paths that stop
; resolving, and the uninstall could not recover them either.
!define DSHTRAIL_REG_SZ 1
!define DSHTRAIL_REG_EXPAND_SZ 2

!define HINT_PATH_KEPT_INSTALL "PATH was left unchanged: the installer could not confirm the registry type of HKCU\Environment\Path (REG_SZ or REG_EXPAND_SZ), and rewriting it without that would break every %VAR% entry it holds. Add $INSTDIR to your PATH by hand."
!define HINT_PATH_KEPT_UNINSTALL "PATH was left unchanged: HKCU\Environment\Path is no longer stored as REG_SZ or REG_EXPAND_SZ, so it cannot be restored without changing what it means. Remove $INSTDIR from PATH by hand."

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

; Append the install directory to the *user* PATH without changing how that
; value is stored. HKCU\Environment\Path is usually REG_EXPAND_SZ; writing it
; back with WriteRegStr (REG_SZ) turns every "%VAR%" entry in it into a literal
; path, those tools drop off PATH, and the uninstall cannot put them back. So:
; read the raw text, establish the value type, write it back with that type, and
; when the type cannot be established leave PATH alone and say so - a PATH with
; the wrong type is worse than a missing entry.
;
; ReadRegStr returns the stored text untouched (expanding is what
; ReadRegExpandStr does, and it must not be used here). The value type has no
; NSIS instruction behind it, so ask advapi32 directly: with a NULL data pointer
; RegQueryValueExW only reports type and size and answers ERROR_MORE_DATA.
; HKEY_CURRENT_USER is 0x80000001, which no 32-bit signed literal can spell, so
; it is built with two IntOp steps. Results: $R5 raw text, $R6 type
; (0 none yet, 1 REG_SZ, 2 REG_EXPAND_SZ, -1 unknown), $R2 byte length.
!macro ReadUserPathRaw
  StrCpy $R5 ""
  StrCpy $R6 -1
  StrCpy $R2 0                  ; size of the value in bytes, computed below
  StrCpy $R3 -1                 ; last advapi32 return code
  ; HKEY_CURRENT_USER is 0x80000001, which no 32-bit signed literal can spell,
  ; so it is built with two IntOp steps into $R0.
  IntOp $R0 2147483647 + 1
  IntOp $R0 $R0 + 1
  ; The value lives under HKCU\Environment, not at the HKCU root.
  ;
  ; RegGetValueW is asked twice with one accepted type each, so the answer is the
  ; return code alone. Output parameters (`*i .Rx`) did not reach their NSIS
  ; variables on a real runner -- the opened handle read back as the HKCU constant
  ; -- and a probe that only reads a return code cannot hit that.
  ; RRF_RT_REG_EXPAND_SZ = 4, RRF_RT_REG_SZ = 2. Ask EXPAND_SZ first: RRF_RT_REG_SZ
  ; also accepts an expandable string, so asking it first reports every PATH as
  ; REG_SZ and the write below then downgrades it -- which is the bug this probe
  ; exists to prevent.
  ; RRF_NOEXPAND (0x10000000) keeps RegGetValueW from expanding the value before it
  ; answers; without it an expandable string is reported as REG_SZ and written back
  ; as one. 0x10000004 = NOEXPAND | REG_EXPAND_SZ, 0x10000002 = NOEXPAND | REG_SZ.
  System::Call 'ADVAPI32::RegGetValueW(p $R0, t "Environment", t "Path", i 0x10000004, p 0, p 0, p 0) i .R3'
  ${If} $R3 == 0
    StrCpy $R6 2
  ${Else}
    System::Call 'ADVAPI32::RegGetValueW(p $R0, t "Environment", t "Path", i 0x10000002, p 0, p 0, p 0) i .R3'
    ${If} $R3 == 0
      StrCpy $R6 1
    ${ElseIf} $R3 == 2
      ; ERROR_FILE_NOT_FOUND: there is no Path value yet.
      StrCpy $R6 0
    ${EndIf}
  ${EndIf}
  ReadRegStr $R5 HKCU "Environment" "Path"
  ; The byte size the length check needs comes from the text itself: a REG_SZ or
  ; REG_EXPAND_SZ value is UTF-16 with a terminator.
  StrLen $R2 $R5
  IntOp $R2 $R2 * 2
  IntOp $R2 $R2 + 2
  ; "no value" and "empty value" have to agree; when they do not, the type was
  ; not established and PATH must not be rewritten.
  ${If} $R6 == 0
  ${AndIf} $R5 != ""
    StrCpy $R6 -1
  ${EndIf}
!macroend

Function AddToUserPath
  !insertmacro ReadUserPathRaw
  ; Temporary diagnostics: which step of the type probe fails on a runner where the
  ; install itself succeeds. Removed once the probe is proven.
  WriteRegStr HKCU "${APP_KEY}" "DebugOpenRc" "$R8"
  WriteRegStr HKCU "${APP_KEY}" "DebugQueryRc" "$R3"
  WriteRegStr HKCU "${APP_KEY}" "DebugType" "$R6"
  WriteRegStr HKCU "${APP_KEY}" "DebugSize" "$R2"
  WriteRegStr HKCU "${APP_KEY}" "DebugHkey" "$R7"
  StrCpy $7 "$R5"                    ; original text, for PrevPath and rollback
  ; Whole-segment match only. A plain substring test also matches
  ; "...\dsh-trail-old", so a user with a look-alike folder would be told the
  ; entry is already there while the real one is missing.
  StrCpy $1 ";$7;"
  StrCpy $2 ";$INSTDIR;"
  ${StrStr} $R7 "$1" "$2"
  ${IfNot} $R7 == ""
    DetailPrint "PATH already contains $INSTDIR"
    Return
  ${EndIf}

  StrCpy $8 0
  ${If} $R6 == 0
    StrCpy $8 1
  ${EndIf}
  StrCpy $R9 $R6
  ${If} $R9 == 0
    ; Nothing stored yet: create it the way the Windows environment editor does.
    StrCpy $R9 ${DSHTRAIL_REG_EXPAND_SZ}
  ${EndIf}
  ${If} $R9 != ${DSHTRAIL_REG_SZ}
  ${AndIf} $R9 != ${DSHTRAIL_REG_EXPAND_SZ}
    DetailPrint "PATH left unchanged: unknown registry type for HKCU\Environment\Path."
    IfSilent +2
    MessageBox MB_ICONINFORMATION|MB_OK "${HINT_PATH_KEPT_INSTALL}"
    Return
  ${EndIf}

  ; Never hand this to the fixed-size NSIS string half way: losing the tail of
  ; someone's PATH is the accident this function exists to prevent.
  ${If} $R2 > 0
    IntOp $R4 $R2 / 2                ; bytes -> characters, terminator included
  ${Else}
    StrCpy $R4 0
  ${EndIf}
  IntOp $R4 $R4 + 280                ; room for ";$INSTDIR" and the terminator
  ${If} $R4 >= ${NSIS_MAX_STRLEN}
    DetailPrint "PATH left unchanged: the existing value is too long to rewrite safely."
    IfSilent +2
    MessageBox MB_ICONINFORMATION|MB_OK "${HINT_PATH_KEPT_INSTALL}"
    Return
  ${EndIf}

  WriteRegStr HKCU "${APP_KEY}" "PrevPath" "$7"
  ${If} $7 == ""
    StrCpy $R7 "$INSTDIR"
  ${Else}
    ; A PATH that already ends in a separator would get an empty segment here.
    StrCpy $R8 "$7" 1 -1
    ${If} $R8 == ";"
      StrCpy $R7 "$7$INSTDIR"
    ${Else}
      StrCpy $R7 "$7;$INSTDIR"
    ${EndIf}
  ${EndIf}
  ${If} $R9 == ${DSHTRAIL_REG_EXPAND_SZ}
    WriteRegExpandStr HKCU "Environment" "Path" "$R7"
  ${Else}
    WriteRegStr HKCU "Environment" "Path" "$R7"
  ${EndIf}

  ; Check what actually landed. If the type moved, undo the write instead of
  ; shipping a PATH whose %VAR% entries no longer resolve.
  !insertmacro ReadUserPathRaw
  ${If} $R6 != $R9
    ${If} $8 == 1
      DeleteRegValue HKCU "Environment" "Path"
    ${ElseIf} $R9 == ${DSHTRAIL_REG_EXPAND_SZ}
      WriteRegExpandStr HKCU "Environment" "Path" "$7"
    ${Else}
      WriteRegStr HKCU "Environment" "Path" "$7"
    ${EndIf}
    DeleteRegValue HKCU "${APP_KEY}" "PrevPath"
    DetailPrint "PATH left unchanged: writing it back did not keep its registry type."
    IfSilent +2
    MessageBox MB_ICONINFORMATION|MB_OK "${HINT_PATH_KEPT_INSTALL}"
    Return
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
  !insertmacro ReadUserPathRaw
  ReadRegStr $1 HKCU "${APP_KEY}" "PrevPath"
  ; Build the expected value in a variable: a ';' written directly inside a
  ; LogicLib condition starts a comment and silently truncates the comparison.
  ; The install appends without a second separator when the original already ends
  ; in one, so the expected value has to be built the same way -- otherwise the
  ; comparison never matches and the PATH is left behind as "edited by the user".
  ${If} $1 == ""
    StrCpy $2 "$INSTDIR"
  ${Else}
    StrCpy $3 "$1" 1 -1
    ${If} $3 == ";"
      StrCpy $2 "$1$INSTDIR"
    ${Else}
      StrCpy $2 "$1;$INSTDIR"
    ${EndIf}
  ${EndIf}
  ${If} $R5 == $2
    ; Put the original back with the type it had; falling back to REG_SZ here
    ; would do the same damage the install path exists to avoid.
    ${If} $R6 == ${DSHTRAIL_REG_EXPAND_SZ}
      WriteRegExpandStr HKCU "Environment" "Path" "$1"
      DetailPrint "PATH  - $INSTDIR"
    ${ElseIf} $R6 == ${DSHTRAIL_REG_SZ}
      WriteRegStr HKCU "Environment" "Path" "$1"
      DetailPrint "PATH  - $INSTDIR"
    ${Else}
      DetailPrint "PATH left unchanged: could not confirm its registry type."
      IfSilent +2
      MessageBox MB_ICONINFORMATION|MB_OK "${HINT_PATH_KEPT_UNINSTALL}"
    ${EndIf}
  ${ElseIf} $R5 == "$INSTDIR"
    DeleteRegValue HKCU "Environment" "Path"
    DetailPrint "PATH  - $INSTDIR"
  ${Else}
    DetailPrint "PATH was edited after install; leaving it as it is."
  ${EndIf}
  Call un.BroadcastEnvironmentChange

  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "${APP_KEY}"
SectionEnd
