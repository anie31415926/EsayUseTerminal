' 静默启动 Spark Terminal（不弹黑框）
Option Explicit
Dim fso, scriptDir, WshShell, result, launchError
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = scriptDir
On Error Resume Next
result = WshShell.Run("node """ & scriptDir & "\scripts\launch.mjs"" --silent", 0, True)
launchError = Err.Description
On Error GoTo 0
If Len(launchError) > 0 Then
  MsgBox "Spark Terminal could not run its launcher: " & launchError, 16, "Spark Terminal"
  WScript.Quit 1
End If
If result <> 0 Then
  MsgBox "Spark Terminal did not finish opening its window. See " & scriptDir & "\launch-error.log", 16, "Spark Terminal"
End If
WScript.Quit result
