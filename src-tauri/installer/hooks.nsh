!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!define EAGLECLONE_COLLECTOR_SCRIPT "${__FILEDIR__}\..\..\scripts\install-collector.ps1"

!define EAGLECLONE_ASSOCIATIONS_SCRIPT "${__FILEDIR__}\..\..\scripts\file-associations.ps1"

!macro EAGLECLONE_ASSOCIATIONS ACTION OUTDIR
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=file-associations.ps1 "${EAGLECLONE_ASSOCIATIONS_SCRIPT}"
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\file-associations.ps1" -Executable "$INSTDIR\${MAINBINARYNAME}.exe" -Action ${ACTION}'
  Pop $0
  SetOutPath "${OUTDIR}"
  ${If} $0 != 0
    DetailPrint "EagleClone file association update failed ($0)"
  ${EndIf}
!macroend

Var EagleCloneHadDesktopShortcut

; Tauri closes only the main exe. The browser starts the collector host for
; each message, so close it the same way before its file is replaced.
!macro EAGLECLONE_CLOSE_COLLECTOR_HOST
  ${If} ${FileExists} "$INSTDIR\collector\eagleclone-collector-host.exe"
    !insertmacro CheckIfAppIsRunning "$INSTDIR\collector\eagleclone-collector-host.exe" "${PRODUCTNAME}"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro EAGLECLONE_CLOSE_COLLECTOR_HOST
  IfFileExists "$DESKTOP\${PRODUCTNAME}.lnk" 0 +2
    StrCpy $EagleCloneHadDesktopShortcut 1
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro EAGLECLONE_ASSOCIATIONS install "$INSTDIR"
  ; Tauri creates a desktop shortcut when the finish page is skipped.
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${If} $EagleCloneHadDesktopShortcut != 1
      !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      Pop $0
      ${If} $0 = 1
        Delete "$DESKTOP\${PRODUCTNAME}.lnk"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro EAGLECLONE_CLOSE_COLLECTOR_HOST
  ${If} $UpdateMode <> 1
    ${If} ${FileExists} "$INSTDIR\collector\registration\*.*"
      ; Run the same check as Tauri before touching the registration.
      !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
      InitPluginsDir
      SetOutPath "$PLUGINSDIR"
      File /oname=cleanup-collector.ps1 "${EAGLECLONE_COLLECTOR_SCRIPT}"
      nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\cleanup-collector.ps1" -ManifestDirectory "$INSTDIR\collector\registration" -InstallerCleanup'
      Pop $0
      SetOutPath "$TEMP"
      ${If} $0 != 0
        MessageBox MB_OK|MB_ICONSTOP "ブラウザー連携の登録を解除できませんでした。もう一度アンインストールを実行してください。" /SD IDOK
        Abort
      ${EndIf}
      Delete "$INSTDIR\collector\registration\install.ps1"
      RMDir "$INSTDIR\collector\registration"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    !insertmacro EAGLECLONE_ASSOCIATIONS remove "$TEMP"
  ${EndIf}
!macroend
