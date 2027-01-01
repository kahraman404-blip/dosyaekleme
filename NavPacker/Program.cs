static class Program
{
    [STAThread]
    static void Main()
    {
        ApplicationConfiguration.Initialize();
        var form = new Form { Text = "NavMesh Paketleyici", ClientSize = new Size(560, 230), StartPosition = FormStartPosition.CenterScreen };
        TextBox Row(string label, int y)
        {
            var box = new TextBox { Left = 150, Top = y, Width = 310 };
            var pick = new Button { Text = "Seç...", Left = 470, Top = y - 1, Width = 75 };
            pick.Click += (_, _) =>
            {
                using var d = new FolderBrowserDialog();
                if (d.ShowDialog() == DialogResult.OK) box.Text = d.SelectedPath;
            };
            form.Controls.AddRange(new Control[] { new Label { Text = label, Left = 15, Top = y + 3, Width = 130 }, box, pick });
            return box;
        }
        var nav = Row("NavMesh klasörü", 20);
        var media = Row("Media JSON (isteğe bağlı)", 55);
        var run = new Button { Text = "Paketle", Left = 150, Top = 95, Width = 120, Height = 32 };
        var bar = new ProgressBar { Left = 15, Top = 145, Width = 530 };
        var status = new Label { Left = 15, Top = 180, Width = 530, Height = 40 };
        form.Controls.AddRange(new Control[] { run, bar, status });
        run.Click += async (_, _) =>
        {
            using var save = new FolderBrowserDialog { Description = "Web projesinin klasörünü seç (NavData içine yazılır)" };
            if (save.ShowDialog() != DialogResult.OK) return;
            run.Enabled = false;
            var progress = new Progress<(int Done, int Total)>(p =>
            {
                bar.Maximum = p.Total; bar.Value = p.Done;
                status.Text = $"Bölge {p.Done}/{p.Total}";
            });
            string root = nav.Text, mediaDir = media.Text, output = Path.Combine(save.SelectedPath, "NavData");
            try { status.Text = await Task.Run(() => Packer.Run(root, mediaDir, output, progress)); }
            catch (Exception ex) { status.Text = "Hata"; MessageBox.Show(ex.Message); }
            run.Enabled = true;
        };
        Application.Run(form);
    }
}
