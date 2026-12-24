!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!define EAGLECLONE_COLLECTOR_SCRIPT "${__FILEDIR__}\..\..\scripts\install-collector.ps1"

Var EagleCloneHadDesktopShortcut

; The main application's shutdown closes the broker pipe and its isolated Job.
; Check only this installation's versioned host files before replacing them.
!macro EAGLECLONE_REQUIRE_HTML_HOST_IDLE
  Push $R0
  Push $R1
  Push $R2
  FindFirst $R0 $R1 "$INSTDIR\html-host\*"
  ${DoWhile} $R1 != ""
    ${If} $R1 != "."
    ${AndIf} $R1 != ".."
    ${AndIf} ${FileExists} "$INSTDIR\html-host\$R1\HtmlHost.exe"
      ClearErrors
      FileOpen $R2 "$INSTDIR\html-host\$R1\HtmlHost.exe" a
      ${If} ${Errors}
        FindClose $R0
        MessageBox MB_OK|MB_ICONSTOP "HTML ビューアーを終了し、もう一度実行してください。" /SD IDOK
        Abort
      ${EndIf}
      FileClose $R2
    ${EndIf}
    FindNext $R0 $R1
  ${Loop}
  FindClose $R0
  Pop $R2
  Pop $R1
  Pop $R0
!macroend

; Tauri closes only the main exe. The browser starts the collector host for
; each message, so close it the same way before its file is replaced.
!macro EAGLECLONE_CLOSE_COLLECTOR_HOST
  ${If} ${FileExists} "$INSTDIR\collector\eagleclone-collector-host.exe"
    !insertmacro CheckIfAppIsRunning "$INSTDIR\collector\eagleclone-collector-host.exe" "${PRODUCTNAME}"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro EAGLECLONE_CLOSE_COLLECTOR_HOST
  !insertmacro EAGLECLONE_REQUIRE_HTML_HOST_IDLE
  IfFileExists "$DESKTOP\${PRODUCTNAME}.lnk" 0 +2
    StrCpy $EagleCloneHadDesktopShortcut 1
!macroend

!macro NSIS_HOOK_POSTINSTALL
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
  !insertmacro EAGLECLONE_REQUIRE_HTML_HOST_IDLE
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
