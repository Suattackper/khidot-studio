using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;

internal static class KhiDotLauncher
{
    private const string RuntimeName = "KhiDot Dub Studio Runtime.exe";

    [STAThread]
    private static void Main(string[] args)
    {
        string appDirectory = AppDomain.CurrentDomain.BaseDirectory;
        string runtimePath = Path.Combine(appDirectory, RuntimeName);

        try
        {
            if (!File.Exists(runtimePath))
                throw new FileNotFoundException("Không tìm thấy runtime của ứng dụng.", runtimePath);

            var startInfo = new ProcessStartInfo
            {
                FileName = runtimePath,
                WorkingDirectory = appDirectory,
                UseShellExecute = false,
                Arguments = "--disable-gpu --no-sandbox " + JoinArguments(args)
            };

            Process.Start(startInfo);
        }
        catch (Exception error)
        {
            MessageBox.Show(
                "Không thể mở KhiDot Dub Studio.\n\n" + error.Message,
                "KhiDot Dub Studio",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        }
    }

    private static string JoinArguments(string[] args)
    {
        var result = new StringBuilder();
        foreach (string argument in args)
        {
            if (result.Length > 0) result.Append(' ');
            result.Append(QuoteArgument(argument));
        }
        return result.ToString();
    }

    private static string QuoteArgument(string argument)
    {
        if (argument.Length > 0 && argument.IndexOfAny(new[] { ' ', '\t', '"' }) < 0)
            return argument;

        var result = new StringBuilder("\"");
        int backslashes = 0;
        foreach (char character in argument)
        {
            if (character == '\\')
            {
                backslashes++;
                continue;
            }

            if (character == '"')
            {
                result.Append('\\', backslashes * 2 + 1);
                result.Append('"');
                backslashes = 0;
                continue;
            }

            result.Append('\\', backslashes);
            result.Append(character);
            backslashes = 0;
        }

        result.Append('\\', backslashes * 2);
        result.Append('"');
        return result.ToString();
    }
}
