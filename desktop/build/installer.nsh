; Extra steps for the Windows installer (electron-builder NSIS).

; Uninstall: remove the "start at login" task JS-Deck created (see src/autostart.ts).
; Not on an update: the old version is uninstalled first, and the new one keeps the task.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ReadEnvStr $0 USERNAME
    nsExec::Exec 'schtasks.exe /Delete /TN "JS-Deck - $0" /F'
  ${endIf}
!macroend
