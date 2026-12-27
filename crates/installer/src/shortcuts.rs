//! Create missing Windows shortcuts and remove only plain links to this installation.

use crate::retired::APP;
use std::path::Path;

const FOLDERS: &str =
    "@([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))";

pub(crate) fn creation_script(install_dir: &Path) -> String {
    creation_script_for_folders(install_dir, FOLDERS)
}

pub(crate) fn removal_command(install_dir: &Path) -> std::process::Command {
    helper(install_dir, &removal_script_for_folders(FOLDERS))
}

fn helper(install_dir: &Path, script: &str) -> std::process::Command {
    let mut cmd = crate::steps::quiet_cmd(
        "powershell",
        &["-NoProfile", "-NonInteractive", "-Command", script],
    );
    cmd.env("KAMIN_LINK_TARGET", install_dir.join(APP));
    cmd
}

fn removal_script_for_folders(folders: &str) -> String {
    format!(
        r#"
        $ErrorActionPreference = 'Stop'
        $w = New-Object -ComObject WScript.Shell
        foreach ($p in {folders}) {{
            if (!$p) {{continue}}
            $link = Join-Path $p 'KaminIDE.lnk'
            try {{
                $item = Get-Item -LiteralPath $link -Force
                if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {{continue}}
                $s = $w.CreateShortcut($link)
                if ([string]::Equals($s.TargetPath, $env:KAMIN_LINK_TARGET, [StringComparison]::OrdinalIgnoreCase) -and
                    $s.Arguments -is [string] -and $s.Arguments.Length -eq 0) {{
                    Remove-Item -LiteralPath $link
                }}
            }} catch {{continue}}
        }}
    "#
    )
}

fn creation_script_for_folders(install_dir: &Path, folders: &str) -> String {
    let target = powershell_literal(&install_dir.join(APP).display().to_string());
    let working_directory = powershell_literal(&install_dir.display().to_string());

    format!(
        r#"
        $ErrorActionPreference = 'Stop'
        $w = New-Object -ComObject WScript.Shell
        foreach ($p in {folders}) {{
           if (!$p) {{continue}}
           $link = Join-Path $p 'KaminIDE.lnk'
           # An unavailable target may be on a disconnected drive.
           if (Test-Path -LiteralPath $link) {{continue}}
           $s = $w.CreateShortcut($link)
           $s.TargetPath = {target}
           $s.WorkingDirectory = {working_directory}
           $s.Save()
        }}
    "#
    )
}

fn powershell_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_both_shortcuts_with_the_install_directory() {
        let install_dir = Path::new(r"C:\Users\Test\KaminIDE-GPUI");
        let script = creation_script(install_dir);
        let expected_target = install_dir.join("kaminide-gpui.exe");

        assert!(script.contains("[Environment]::GetFolderPath('Programs')"));
        assert!(script.contains("[Environment]::GetFolderPath('Desktop')"));
        assert!(script.contains(&format!("$s.TargetPath = '{}'", expected_target.display())));
        assert!(script.contains("$s.WorkingDirectory = 'C:\\Users\\Test\\KaminIDE-GPUI'"));
    }

    #[test]
    fn escapes_single_quotes_in_install_paths() {
        let script = creation_script(Path::new(r"C:\Users\O'Brien\KaminIDE-GPUI"));

        assert!(script.contains(r"C:\Users\O''Brien\KaminIDE-GPUI"));
        assert!(script.contains("kaminide-gpui.exe'"));
        assert!(!script.contains(r"C:\Users\O'Brien"));
    }

    #[cfg(windows)]
    #[test]
    fn writes_working_directory_to_a_real_windows_shortcut() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let install_dir = root.join("install");
        let shortcut_dir = root.join("shortcuts");
        std::fs::create_dir_all(&install_dir).expect("create install directory");
        std::fs::create_dir_all(&shortcut_dir).expect("create shortcut directory");
        std::fs::write(install_dir.join("kaminide-gpui.exe"), []).expect("create target");

        let folders = format!(
            "@({})",
            powershell_literal(&shortcut_dir.display().to_string())
        );
        let script = creation_script_for_folders(&install_dir, &folders);
        let other = root.join("other");
        std::fs::create_dir(&other).unwrap();
        let foreign = other.join("kaminide-gpui.exe");
        std::fs::write(&foreign, []).unwrap();
        let create_other = creation_script_for_folders(&other, &folders);
        let remove = removal_script_for_folders(&folders);
        let report = root.join("shortcut.txt");
        let check = format!(
            r#"
            $ErrorActionPreference='Stop'
            $file={link}
            {create_other}
            $before=[Convert]::ToBase64String([IO.File]::ReadAllBytes($file))
            {script}
            if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($file)) -cne $before) {{throw 'foreign shortcut changed'}}
            [IO.File]::Delete({other})
            {script}
            {script}
            if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($file)) -cne $before) {{throw 'offline shortcut overwritten'}}
            {remove}
            if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($file)) -cne $before) {{throw 'offline shortcut changed'}}
            [IO.File]::Delete($file)
            {script}
            $s=(New-Object -ComObject WScript.Shell).CreateShortcut($file)
            [IO.File]::WriteAllLines({report}, [string[]]@($s.TargetPath, $s.WorkingDirectory),
                [Text.UTF8Encoding]::new($false))
        "#,
            link = powershell_literal(&shortcut_dir.join("KaminIDE.lnk").display().to_string()),
            other = powershell_literal(&foreign.display().to_string()),
            report = powershell_literal(&report.display().to_string())
        );
        run_fixture(&install_dir, &check);
        // WScript may expand an 8.3 TEMP prefix. Compare the actual objects.
        let found = std::fs::read_to_string(report).unwrap();
        let mut paths = found.lines().map(|p| Path::new(p).canonicalize().unwrap());
        for expected in [install_dir.join("kaminide-gpui.exe"), install_dir] {
            assert_eq!(paths.next().unwrap(), expected.canonicalize().unwrap());
        }
    }

    #[cfg(windows)]
    #[test]
    fn repair_and_uninstall_keep_personal_arguments_but_remove_plain_link() {
        let temp = tempfile::tempdir().unwrap();
        // Use the long path even when TEMP contains 8.3 names, as WScript does.
        let full = temp.path().canonicalize().unwrap();
        let root = Path::new(full.to_str().unwrap().trim_start_matches(r"\\?\"));
        let desktop = root.join("Desktop");
        let programs = root.join("Programs");
        std::fs::create_dir(&desktop).unwrap();
        std::fs::create_dir(&programs).unwrap();
        std::fs::write(root.join(APP), []).unwrap();
        let quote = |p: &Path| powershell_literal(&p.display().to_string());
        let folders = format!("@({}, {})", quote(&desktop), quote(&programs));
        let create = creation_script_for_folders(root, &folders);
        let remove = removal_script_for_folders(&folders);
        let check = format!(
            r#"
            $ErrorActionPreference='Stop'
            {create}
            $personal = {personal}
            $plain = {plain}
            $shortcut = $w.CreateShortcut($personal)
            $shortcut.Arguments = '--folder "private workspace"'
            $shortcut.Save()
            $before = [Convert]::ToBase64String([IO.File]::ReadAllBytes($personal))
            {create}
            {create}
            if (![IO.File]::Exists($plain)) {{throw 'missing default shortcut'}}
            [IO.File]::Delete({app})
            {remove}
            if ([IO.File]::Exists($plain)) {{throw 'plain shortcut remained'}}
            if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($personal)) -cne $before) {{throw 'personal shortcut changed'}}
        "#,
            personal = quote(&desktop.join("KaminIDE.lnk")),
            plain = quote(&programs.join("KaminIDE.lnk")),
            app = quote(&root.join(APP)),
        );
        run_fixture(root, &check);
    }

    #[cfg(windows)]
    fn run_fixture(dir: &Path, check: &str) {
        assert!(!check.contains("GetFolderPath"));
        let mut cmd = helper(dir, check);
        assert!(
            crate::bounded::run(&mut cmd, std::time::Duration::from_secs(120))
                .unwrap()
                .success()
        );
    }
}
