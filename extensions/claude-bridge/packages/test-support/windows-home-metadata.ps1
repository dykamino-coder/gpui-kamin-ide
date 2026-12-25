$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
# Cached directory-entry metadata avoids an extra system call per file. Keep
# the enumeration outside the PowerShell object pipeline for large profiles.
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Collections.Generic;
public static class BridgeHomeMetadata {
    public static void Scan(string root) {
        root = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar);
        var pending = new Stack<FileSystemInfo>();
        foreach (var name in new [] { ".claude", ".kbridge", ".kamin-bridge", ".codex", ".antigravity" }) {
            var full = Path.Combine(root, name);
            try {
                var attributes = File.GetAttributes(full);
                pending.Push((attributes & FileAttributes.Directory) != 0
                    ? (FileSystemInfo)new DirectoryInfo(full) : new FileInfo(full));
            } catch (FileNotFoundException) { }
              catch (DirectoryNotFoundException) { }
        }
        var output = new StreamWriter(Console.OpenStandardOutput(), new System.Text.UTF8Encoding(false), 65536);
        while (pending.Count > 0) {
            var item = pending.Pop();
            var attributes = item.Attributes;
            if ((attributes & FileAttributes.Directory) != 0 &&
                (attributes & FileAttributes.ReparsePoint) == 0) {
                try {
                    foreach (var child in ((DirectoryInfo)item).EnumerateFileSystemInfos()) pending.Push(child);
                } catch (DirectoryNotFoundException) { }
            } else {
                var file = item as FileInfo;
                // No file contents are opened; junctions and symlinks are not followed.
                output.WriteLine(item.FullName.Substring(root.Length + 1) + "\t" +
                    item.LastWriteTimeUtc.Ticks + ":" + (file == null ? 0 : file.Length) + ":" + attributes);
            }
        }
        output.Flush();
    }
}
'@
[BridgeHomeMetadata]::Scan($env:BRIDGE_TEST_GUARD_ROOT)
