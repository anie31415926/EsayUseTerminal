Option Explicit
Dim fso, scriptDir, WshShell, result, launchError
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = scriptDir
On Error Resume Next
result = WshShell.Run("node """ & scriptDir & "\scripts\launch.mjs"" --manager --silent", 0, True)
launchError = Err.Description
On Error GoTo 0
If Len(launchError) > 0 Then
  MsgBox "Spark Instance Manager could not start: " & launchError, 16, "Spark Terminal"
  WScript.Quit 1
End If
If result <> 0 Then
  MsgBox "Spark Instance Manager did not open. See " & scriptDir & "\launch-error.log", 16, "Spark Terminal"
End If
WScript.Quit result
