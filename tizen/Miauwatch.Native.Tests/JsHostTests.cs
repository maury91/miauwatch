using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using Miauwatch.Native;
using Miauwatch.Native.Js;
using Xunit;

namespace Miauwatch.Native.Tests
{
    /// <summary>Bundles js/sample.tsx like the TV build and runs it in Jint against the tree.</summary>
    public class JsHostTests : IDisposable
    {
        static readonly Lazy<string> Bundle = new Lazy<string>(BuildSample);

        readonly TestLoop _loop = new TestLoop();
        readonly ManualClock _clock = new ManualClock();
        readonly RecordingViews _views = new RecordingViews();
        readonly string _data = Path.Combine(Path.GetTempPath(), "miauwatch-test-" + Guid.NewGuid().ToString("N"));
        readonly ShadowTree _tree;
        readonly JsHost _host;

        public JsHostTests()
        {
            Directory.CreateDirectory(_data);
            _tree = new ShadowTree(_views, new FixedWidthText(), _loop, _clock, 1920, 1080, _ => { });
            _host = new JsHost(_loop, _clock, () => _tree, _data, message => { if (message.Contains("error")) throw new Exception(message); });
            _tree.Events = _host;
        }

        public void Dispose() => Directory.Delete(_data, true);

        static string RepoRoot()
        {
            var dir = new DirectoryInfo(AppContext.BaseDirectory);
            while (dir != null && !File.Exists(Path.Combine(dir.FullName, "tizen", "js", "build.mjs"))) dir = dir.Parent;
            return dir?.FullName ?? throw new InvalidOperationException("repository not found");
        }

        static string BuildSample()
        {
            var root = RepoRoot();
            var output = Path.Combine(Path.GetTempPath(), "miauwatch-sample-" + Guid.NewGuid().ToString("N") + ".js");
            var node = Process.Start(new ProcessStartInfo("node", $"tizen/js/build.mjs tizen/Miauwatch.Native.Tests/js/sample.tsx {output}")
            {
                WorkingDirectory = root,
                RedirectStandardError = true,
                RedirectStandardOutput = true,
            });
            var errors = node.StandardError.ReadToEnd();
            node.WaitForExit();
            if (node.ExitCode != 0) throw new Exception("bundle failed: " + errors);
            return File.ReadAllText(output);
        }

        ShadowNode TextNode() => _views.Keys().Select(_tree.Find).FirstOrDefault(n => n?.IsText == true);

        [Fact]
        public void RunsTheAppAndAnswersTheRemote()
        {
            _host.Start(Bundle.Value, "sample.js", "main");
            _loop.DrainUntil(() => TextNode() != null);
            var text = TextNode();
            Assert.Equal("Count 0", text.Text);
            Assert.Equal(new Frame(10, 10, 70, 20), _views.Views[text.Id].Frame);

            _host.Key("Right");
            _loop.DrainUntil(() => TextNode().Text == "Count 1");
            var bar = _tree.Find(_views.Keys().First(id => _tree.Find(id).Type == "View" && _tree.Find(id).Props.ContainsKey("translateX")));
            _loop.DrainUntil(() => _loop.FrameCallbacks > 0);
            _clock.Now += 200;
            _loop.Frame();
            Assert.Equal(10 + 70 + 10 + 100, _views.Views[bar.Id].Frame.X);
        }
    }

    static class RecordingViewsExtensions
    {
        public static System.Collections.Generic.IEnumerable<int> Keys(this RecordingViews views) => views.Views.Keys.ToList();
    }
}
