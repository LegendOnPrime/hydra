' Launches Hydra with no console window.
' Windows has no native "run hidden" flag for .bat files, so this one-line WSH
' wrapper is the standard way to keep a background service off the taskbar.
Set shell = CreateObject("WScript.Shell")
shell.Run """" & Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\")) & "hydra-start.bat""", 0, False
