' Netty Code desktop launcher (public template).
' Starts an already-built app from the repo root without a console window.
' Extra arguments are forwarded to Electron (e.g. --remote-debugging-port=9222 for QA).
' For a local private-workspace build, copy this file to
' scripts/launch-netty-code.local.vbs and set your own environment flags there
' (the *.local.vbs launcher is gitignored).
Option Explicit

Dim fso, shell, scriptDir, root, exePath, entryPath, cmd, i, arg
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
root = fso.GetParentFolderName(scriptDir)
exePath = fso.BuildPath(root, "node_modules\electron\dist\electron.exe")
entryPath = fso.BuildPath(root, "out\main\index.js")

If Not fso.FileExists(exePath) Then
  MsgBox "Electron is not installed in this Netty Code checkout." & vbCrLf & _
         "Run: npm install", vbExclamation, "Netty Code"
  WScript.Quit 1
End If

If Not fso.FileExists(entryPath) Then
  MsgBox "Netty Code has not been built yet (out\main\index.js is missing)." & vbCrLf & _
         "Run: npm run build", vbExclamation, "Netty Code"
  WScript.Quit 1
End If

cmd = """" & exePath & """ """ & root & """"
For i = 0 To WScript.Arguments.Count - 1
  arg = WScript.Arguments(i)
  If InStr(arg, " ") > 0 Then arg = """" & arg & """"
  cmd = cmd & " " & arg
Next

shell.CurrentDirectory = root
shell.Run cmd, 1, False
