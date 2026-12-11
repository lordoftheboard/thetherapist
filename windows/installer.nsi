; Installer für Praxisraum unter Windows (x64), gebaut von
; scripts/package-windows.mjs. Installiert für den aktuellen Benutzer, ohne
; Administratorrechte, nach %LOCALAPPDATA%\Programs\Praxisraum.
; Die Daten liegen getrennt davon in %LOCALAPPDATA%\Praxisraum und bleiben
; bei Update und Deinstallation erhalten.
Unicode true
!include "MUI2.nsh"
!include "x64.nsh"

!ifndef VERSION
  !error "VERSION fehlt"
!endif

; Signieren (optional): SIGNER ist der Befehl, der eine Datei signiert, %1 die
; Datei. Das Deinstallationsprogramm wird beim Erzeugen signiert, bevor es in
; den Installer kommt; der Installer selbst ganz am Ende.
!ifdef SIGNER
  !uninstfinalize '${SIGNER} "%1"' = 0
  !finalize '${SIGNER} "%1"' = 0
!endif

Name "Praxisraum"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\Praxisraum"
InstallDirRegKey HKCU "Software\Praxisraum" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1031 "ProductName" "Praxisraum"
VIAddVersionKey /LANG=1031 "FileDescription" "Praxisraum Installer"
VIAddVersionKey /LANG=1031 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1031 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1031 "LegalCopyright" "Praxisraum"

!define MUI_ICON "${SOURCE}\praxisraum.ico"
!define MUI_UNICON "${SOURCE}\praxisraum.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\Praxisraum.cmd"
!define MUI_FINISHPAGE_RUN_TEXT "Praxisraum jetzt starten"
!define MUI_FINISHPAGE_SHOWREADME "$INSTDIR\LIESMICH.txt"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Hinweise anzeigen"
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "German"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Praxisraum benötigt ein 64-Bit-Windows."
    Abort
  ${EndIf}
FunctionEnd

Section "Praxisraum" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"
  ; Alte Programmdateien entfernen, damit nach einem Update keine Reste bleiben.
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\node"
  File /r "${SOURCE}\*.*"
  WriteUninstaller "$INSTDIR\Deinstallieren.exe"
  CreateDirectory "$SMPROGRAMS\Praxisraum"
  CreateShortcut "$SMPROGRAMS\Praxisraum\Praxisraum.lnk" "$INSTDIR\Praxisraum.cmd" "" "$INSTDIR\praxisraum.ico" 0 SW_SHOWMINIMIZED
  CreateShortcut "$SMPROGRAMS\Praxisraum\Einstellungen und Daten.lnk" "$LOCALAPPDATA\Praxisraum"
  CreateShortcut "$SMPROGRAMS\Praxisraum\Einrichtung im Praxisnetz.lnk" "$INSTDIR\PRAXISNETZ.txt"
  CreateShortcut "$SMPROGRAMS\Praxisraum\Praxisraum deinstallieren.lnk" "$INSTDIR\Deinstallieren.exe"
  WriteRegStr HKCU "Software\Praxisraum" "InstallDir" "$INSTDIR"
  !define UNINST "Software\Microsoft\Windows\CurrentVersion\Uninstall\Praxisraum"
  WriteRegStr HKCU "${UNINST}" "DisplayName" "Praxisraum"
  WriteRegStr HKCU "${UNINST}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST}" "Publisher" "Praxisraum"
  WriteRegStr HKCU "${UNINST}" "DisplayIcon" "$INSTDIR\praxisraum.ico"
  WriteRegStr HKCU "${UNINST}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST}" "UninstallString" '"$INSTDIR\Deinstallieren.exe"'
  WriteRegDWORD HKCU "${UNINST}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST}" "NoRepair" 1
SectionEnd

Section "Verknüpfung auf dem Desktop" SecDesktop
  CreateShortcut "$DESKTOP\Praxisraum.lnk" "$INSTDIR\Praxisraum.cmd" "" "$INSTDIR\praxisraum.ico" 0 SW_SHOWMINIMIZED
SectionEnd

Section /o "Beim Anmelden an Windows starten" SecAutostart
  CreateShortcut "$SMSTARTUP\Praxisraum.lnk" "$INSTDIR\Praxisraum.cmd" "--kein-browser" "$INSTDIR\praxisraum.ico" 0 SW_SHOWMINIMIZED
SectionEnd

Section "Uninstall"
  ; Die Daten in %LOCALAPPDATA%\Praxisraum bleiben bewusst erhalten.
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\node"
  Delete "$INSTDIR\Praxisraum.cmd"
  Delete "$INSTDIR\LIESMICH.txt"
  Delete "$INSTDIR\PRAXISNETZ.txt"
  Delete "$INSTDIR\praxisraum.ico"
  Delete "$INSTDIR\Deinstallieren.exe"
  RMDir "$INSTDIR"
  Delete "$DESKTOP\Praxisraum.lnk"
  Delete "$SMSTARTUP\Praxisraum.lnk"
  RMDir /r "$SMPROGRAMS\Praxisraum"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Praxisraum"
  DeleteRegKey HKCU "Software\Praxisraum"
  MessageBox MB_ICONINFORMATION "Praxisraum wurde entfernt. Die Praxisdaten liegen weiterhin in$\r$\n$LOCALAPPDATA\Praxisraum$\r$\nund können bei Bedarf von Hand gelöscht werden."
SectionEnd

LangString DESC_Main ${LANG_GERMAN} "Das Programm mit allem, was es zum Laufen braucht."
LangString DESC_Desktop ${LANG_GERMAN} "Symbol zum Starten auf dem Desktop."
LangString DESC_Autostart ${LANG_GERMAN} "Startet Praxisraum im Hintergrund, sobald du dich anmeldest."
!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecMain} $(DESC_Main)
  !insertmacro MUI_DESCRIPTION_TEXT ${SecDesktop} $(DESC_Desktop)
  !insertmacro MUI_DESCRIPTION_TEXT ${SecAutostart} $(DESC_Autostart)
!insertmacro MUI_FUNCTION_DESCRIPTION_END
