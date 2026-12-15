using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Linq;
using Miauwatch.Native;
using Miauwatch.Native.Js;
using Xunit;

namespace Miauwatch.Native.Tests
{
    /// <summary>Bundles js/*.tsx like the TV build and runs them in Jint against the tree.</summary>
    public class JsHostTests : IDisposable
    {
        static readonly Lazy<string> Bundle = new Lazy<string>(() => BuildSample("sample.tsx"));
        static readonly Lazy<string> FoundationsBundle = new Lazy<string>(() => BuildSample("foundations.tsx"));
        // The TV's Storybook (tizen/js/storybook), with the frontend's stories tagged `tv`
        static readonly Lazy<string> StorybookBundle = new Lazy<string>(() => BuildSample("../../js/storybook/entry.tsx"));

        readonly TestLoop _loop = new TestLoop();
        readonly ManualClock _clock = new ManualClock();
        readonly RecordingViews _views = new RecordingViews();
        readonly string _data = Path.Combine(Path.GetTempPath(), "miauwatch-test-" + Guid.NewGuid().ToString("N"));
        readonly ShadowTree _tree;
        readonly JsHost _host;
        // Errors the worker thread logged; checked on the test thread while draining.
        readonly ConcurrentQueue<string> _errors = new ConcurrentQueue<string>();
        // Everything the app logged, for tests that follow its console.
        readonly ConcurrentQueue<string> _logs = new ConcurrentQueue<string>();

        public JsHostTests()
        {
            Directory.CreateDirectory(_data);
            _tree = new ShadowTree(_views, new FixedWidthText(), _loop, _clock, 1920, 1080, _ => { });
            _host = new JsHost(_loop, _clock, () => _tree, _data, message =>
            {
                _logs.Enqueue(message);
                if (message.Contains("error")) _errors.Enqueue(message);
            });
            _tree.Events = _host;
        }

        public void Dispose() => Directory.Delete(_data, true);

        static string RepoRoot()
        {
            var dir = new DirectoryInfo(AppContext.BaseDirectory);
            while (dir != null && !File.Exists(Path.Combine(dir.FullName, "tizen", "js", "build.mjs"))) dir = dir.Parent;
            return dir?.FullName ?? throw new InvalidOperationException("repository not found");
        }

        static string BuildSample(string entry)
        {
            var root = RepoRoot();
            // Its own folder: the build writes icon masks beside the bundle.
            var outDir = Path.Combine(Path.GetTempPath(), "miauwatch-sample-" + Guid.NewGuid().ToString("N"));
            var output = Path.Combine(outDir, "app.js");
            var start = new ProcessStartInfo("node")
            {
                WorkingDirectory = root,
                RedirectStandardError = true,
                RedirectStandardOutput = true,
            };
            start.ArgumentList.Add("tizen/js/build.mjs");
            start.ArgumentList.Add("tizen/Miauwatch.Native.Tests/js/" + entry);
            start.ArgumentList.Add(output);
            using (var node = Process.Start(start) ?? throw new InvalidOperationException("node didn't start"))
            {
                try
                {
                    // Both streams read at once, so neither pipe fills and blocks node.
                    var stdout = node.StandardOutput.ReadToEndAsync();
                    var stderr = node.StandardError.ReadToEndAsync();
                    if (!node.WaitForExit(120_000))
                    {
                        node.Kill(true);
                        throw new TimeoutException("bundling the sample took over 2 minutes");
                    }
                    node.WaitForExit();
                    if (node.ExitCode != 0) throw new Exception("bundle failed: " + stderr.Result + stdout.Result);
                    if (entry == "foundations.tsx" && !File.Exists(Path.Combine(outDir, "icons", "mdi-play@36.png")))
                        throw new Exception("the build wrote no icon masks");
                    return File.ReadAllText(output);
                }
                finally
                {
                    if (Directory.Exists(outDir)) Directory.Delete(outDir, true);
                }
            }
        }

        void DrainUntil(Func<bool> done) => _loop.DrainUntil(() =>
        {
            if (_errors.TryDequeue(out var error)) throw new Exception(error);
            return done();
        });

        ShadowNode TextNode() => _views.Keys().Select(_tree.Find).FirstOrDefault(n => n?.IsText == true);

        [Fact]
        public void RunsTheAppAndAnswersTheRemote()
        {
            _host.Start(Bundle.Value, "sample.js", "main");
            DrainUntil(() => TextNode() != null);
            var text = TextNode();
            Assert.Equal("Count 0", text.Text);
            Assert.Equal(new Frame(10, 10, 70, 20), _views.Views[text.Id].Frame);

            _host.Key("Right");
            DrainUntil(() => TextNode().Text == "Count 1");
            var bar = _tree.Find(_views.Keys().First(id => _tree.Find(id).Type == "View" && _tree.Find(id).Props.ContainsKey("translateX")));
            // Count 1's animation (to 100 over 100 ms) starts from the worker: keep frames coming
            // until the bar gets there, rather than assuming which animation the first frame runs.
            var target = 10 + 70 + 10 + 100;
            DrainUntil(() =>
            {
                _clock.Now += 50;
                _loop.Frame();
                return _views.Views[bar.Id].Frame.X == target;
            });
            Assert.Equal(target, _views.Views[bar.Id].Frame.X);
        }

        [Fact]
        public void HomeUpdatesTheSettledHeroWithoutAnotherKey()
        {
            _host.Config["server"] = "https://home.test";
            const string data = """
                localStorage.setItem('miauwatch.session', 'test');
                fetch = function(input) {
                  var url = String(input.url || input);
                  var items = url.indexOf('/api/lists') >= 0
                    ? [{ slug: 'movies', name: 'Movies' }]
                    : ['First', 'Second'].map(function(title) {
                        return { _type: 'movie', title: title, genres: [], overview: '' };
                      });
                  return Promise.resolve(new Response(JSON.stringify({ results: items })));
                };
                """;
            _host.Start(data + "\n" + BuildSample("../../js/home-demo/entry.tsx"), "home.js", "main");
            bool Shows(string title) => _views.Keys().Any(id => _tree.Find(id)?.Text == title);
            DrainUntil(() => Shows("First") && _logs.Contains("console.log: home ready"));
            _host.Key("Right");
            DrainUntil(() => Shows("Second"));
            _host.Key("Left");
            DrainUntil(() => Shows("First"));
        }

        [Fact]
        public void HomeHasTheRailAndTheLogo()
        {
            _host.Config["server"] = "https://home.test";
            const string data = """
                localStorage.setItem('miauwatch.session', 'test');
                fetch = function(input) {
                  var url = String(input.url || input);
                  var items = url.indexOf('/api/lists') >= 0
                    ? [{ slug: 'movies', name: 'Movies' }]
                    : ['First', 'Second'].map(function(title) {
                        return { _type: 'movie', title: title, genres: [], overview: '' };
                      });
                  return Promise.resolve(new Response(JSON.stringify({ results: items })));
                };
                """;
            _host.Start(data + "\n" + BuildSample("../../js/home-demo/entry.tsx"), "home.js", "main");
            ShadowNode Find(Func<ShadowNode, bool> match) => _views.Keys().Select(_tree.Find).FirstOrDefault(n => n != null && match(n));
            ShadowNode Label(string text) => Find(n => n.IsText && n.Text == text);
            DrainUntil(() => Label("First") != null && _logs.Contains("console.log: home ready"));

            // The corner logo: 4vh (43.2 pt) tall, from the 44 px raster, lined up with the cards
            var logo = Find(n => n.Type == "Image" && n.Str("uri") == "res:brand/logo@44.png");
            Assert.NotNull(logo);
            Assert.InRange(_views.Views[logo.Id].Frame.Height, 43, 44);
            // The compact rail: icons only
            Assert.Null(Label("Search"));
            Assert.NotNull(Find(n => n.Type == "Image" && n.Str("uri") == "res:icons/mdi-magnify@36.png"));

            // Left on the first card enters the rail at Search, expanded with its labels and focused
            _host.Key("Left");
            DrainUntil(() => Label("Search") != null);
            Assert.Equal("#000000ff", Label("Search").Str("color"));
            Assert.Equal("#ffffffff", Label("Notifications").Str("color"));
            _host.Key("Down");
            DrainUntil(() => Label("Settings")?.Str("color") == "#000000ff");
            // Right goes back to the cards and the rail folds
            _host.Key("Right");
            DrainUntil(() => Label("Search") == null);
            _host.Key("Right");
            DrainUntil(() => Label("Second") != null);
        }

        [Fact]
        public void DrawsTheDesignSystemFoundations()
        {
            _host.Start(FoundationsBundle.Value, "foundations.js", "main");
            ShadowNode Node(Func<ShadowNode, bool> match) => _views.Keys().Select(_tree.Find).FirstOrDefault(n => n != null && match(n));
            DrainUntil(() => Node(n => n.Type == "Image") != null);

            // Type roles in TV points (a rem is 24): title is 2rem, weight 600; secondary is its tone.
            var title = Node(n => n.IsText && n.Text == "Title");
            Assert.Equal(48, title.Num("fontSize", 0));
            Assert.Equal("600", title.Str("fontWeight"));
            var helper = Node(n => n.IsText && n.Text == "Helper");
            Assert.Equal("#a6adafff", helper.Str("color"));
            Assert.Equal(2, helper.Num("numberOfLines", 0));

            // The md icon (1.5rem) draws the 36 px mask, tinted.
            var icon = Node(n => n.Type == "Image");
            Assert.Equal("res:icons/mdi-play@36.png", icon.Str("uri"));
            Assert.Equal("#ff0000ff", icon.Str("tintColor"));
            Assert.Equal(36, _views.Views[icon.Id].Frame.Width);

            // The outline: 3 pt wide, 3 pt out (focusRing 0.125rem each), corners following the radius.
            var outline = Node(n => n.Type == "View" && n.Str("borderColor") == "#ffffffff");
            var control = _views.Views[outline.Parent.Id].Frame;
            var ring = _views.Views[outline.Id].Frame;
            Assert.Equal(new Frame(control.X - 6, control.Y - 6, control.Width + 12, control.Height + 12), ring);
            Assert.Equal(3, outline.Num("borderWidth", 0));
            Assert.Equal(18, outline.Num("borderRadius", 0));

            // Buttons: md is 2.5rem (60 pt) high, its label in the label role (1rem, 500); on a
            // solid surface an edge in the control colour, a white fill and black label when focused.
            Frame FrameOf(ShadowNode n) => _views.Views[n.Id].Frame;
            var play = Node(n => n.IsText && n.Text == "Play");
            var button = play.Parent;
            Assert.Equal(60, FrameOf(button).Height);
            Assert.Equal(24, play.Num("fontSize", 0));
            Assert.Equal("500", play.Str("fontWeight"));
            Assert.Equal("#ffffffff", play.Str("color"));
            Assert.Equal("#70777aff", button.Str("borderColor"));
            Assert.Equal(1, button.Num("borderWidth", 0));
            // The icon slot (1.5rem) before the label, its mask tinted with the label's colour
            var slot = button.Children[0];
            Assert.Equal(36, FrameOf(slot).Width);
            var mask = Node(n => n.Type == "Image" && n != icon && n.Str("tintColor") == "#ffffffff");
            Assert.NotNull(mask);
            var focusedLabel = Node(n => n.IsText && n.Text == "Focused");
            Assert.Equal("#000000ff", focusedLabel.Str("color"));
            Assert.Equal("#ffffffff", focusedLabel.Parent.Str("backgroundColor"));
            Assert.Equal("#00000000", focusedLabel.Parent.Str("borderColor"));
            // The circle: lg is 3rem (72 pt) across, and its tooltip adds nothing on the TV
            Assert.Contains(_views.Keys().Select(_tree.Find), n => n?.Type == "View" && FrameOf(n).Width == 72 && FrameOf(n).Height == 72);

            // Chips are md on the TV (60 pt). A passive one is a quiet opaque pill.
            var drama = Node(n => n.IsText && n.Text == "Drama");
            Assert.Equal(60, FrameOf(drama.Parent).Height);
            Assert.Equal("#182023ff", drama.Parent.Str("backgroundColor"));
            // A selected filter shows the check, on its translucent fill with the solid surface's edge
            Assert.NotNull(Node(n => n.Type == "Image" && n.Str("uri") == "res:icons/mdi-check@36.png"));
            var filter = Node(n => n.IsText && n.Text == "4K").Parent;
            Assert.Equal("#70777aff", filter.Str("borderColor"));
            Assert.Equal(60, FrameOf(filter).Height);
            // A removable chip: a 1 pt edge and a 3 pt inset (0.125rem) around two parts, 52 pt high;
            // the remove part is a circle 6 pt (2xs) after the body, focused here, its close icon at 1.25rem (30 pt)
            var body = Node(n => n.IsText && n.Text == "dune").Parent;
            var pill = body.Parent;
            Assert.Equal(60, FrameOf(pill).Height);
            Assert.Equal(1, pill.Num("borderWidth", 0));
            Assert.Equal(52, FrameOf(body).Height);
            var remove = pill.Children[1];
            Assert.Equal(52, FrameOf(remove).Height);
            Assert.Equal(52, FrameOf(remove).Width);
            Assert.Equal("#ffffffff", remove.Str("backgroundColor"));
            Assert.Equal(FrameOf(body).X + FrameOf(body).Width + 6, FrameOf(remove).X);
            var close = Node(n => n.Type == "Image" && n.Str("uri") == "res:icons/mdi-close@36.png");
            Assert.Equal(30, _views.Views[close.Id].Frame.Width);

            // Choices: the label beside a 1.25rem (30 pt) indicator,
            // checked as a white fill with the check-bold mask (1rem: the 24 px one)
            var seasons = Node(n => n.IsText && n.Text == "Seasons");
            var checkboxFrame = seasons.Parent.Parent;
            var box = checkboxFrame.Children[0].Children[0];
            Assert.Equal(30, FrameOf(box).Width);
            Assert.Equal(30, FrameOf(box).Height);
            Assert.Equal("#f5f5f5ff", box.Str("backgroundColor"));
            Assert.NotNull(Node(n => n.Type == "Image" && n.Str("uri") == "res:icons/mdi-check-bold@24.png"));
            // The switch spans the row with its track (54 × 30 pt) at the far end, the thumb moved
            // to the end when on, and the outline around the whole row when focused
            var syncing = Node(n => n.IsText && n.Text == "Syncing");
            var switchFrame = syncing.Parent.Parent;
            Assert.Equal(480, FrameOf(switchFrame).Width);
            var track = switchFrame.Children[1].Children[0];
            Assert.Equal(54, FrameOf(track).Width);
            Assert.Equal(30, FrameOf(track).Height);
            Assert.Equal(FrameOf(switchFrame).X + 480, FrameOf(track).X + FrameOf(track).Width);
            var thumb = track.Children[0];
            Assert.Equal(21, FrameOf(thumb).Width);
            // 0.0625rem inset after the 0.125rem border, then 1rem of travel: 28.5 pt from the track's edge
            Assert.InRange(FrameOf(thumb).X - FrameOf(track).X, 28, 29);
            var switchRing = switchFrame.Children[2];
            Assert.Equal(1, switchRing.Num("opacity", 0));
            // A radio group: its label, the chosen option's ring in the text colour, and the error
            Assert.NotNull(Node(n => n.IsText && n.Text == "Quality"));
            var hd = Node(n => n.IsText && n.Text == "HD").Parent.Parent;
            Assert.Equal("#ef4b52ff", hd.Children[0].Children[0].Str("borderColor"));
            Assert.NotNull(Node(n => n.IsText && n.Text == "Pick one"));
        }
        // The story the runner shows next ("console.log: story <id>"), or null if none within `wait`.
        string NextStoryLog(TimeSpan wait)
        {
            var deadline = DateTime.UtcNow + wait;
            while (DateTime.UtcNow < deadline)
            {
                if (_errors.TryDequeue(out var error)) throw new Exception(error);
                if (_logs.TryDequeue(out var message))
                {
                    const string prefix = "console.log: story ";
                    if (message.StartsWith(prefix, StringComparison.Ordinal)) return message.Substring(prefix.Length);
                    continue;
                }
                if (!_loop.Drain()) System.Threading.Thread.Sleep(5);
            }
            return null;
        }

        [Fact]
        public void RendersEveryStoryTaggedForTheTv()
        {
            _host.Start(StorybookBundle.Value, "storybook.js", "main");
            // Down through the list: each story previews once focus rests, and any that throws
            // logs an error, which fails the test. At the last story Down changes nothing.
            var shown = new System.Collections.Generic.List<string>();
            for (var id = NextStoryLog(TimeSpan.FromSeconds(10)); id != null; id = NextStoryLog(TimeSpan.FromSeconds(2)))
            {
                shown.Add(id);
                _host.Key("Down");
            }
            Assert.Contains("design-system-controls-button--states-on-solid", shown);
            Assert.Contains("design-system-controls-iconbutton--sizes", shown);
            Assert.Contains("design-system-foundations-text--roles", shown);
            Assert.Contains("design-system-collections-chip--over-artwork", shown);
            Assert.DoesNotContain("design-system-collections-chip--search-filters", shown);
            Assert.Contains("design-system-choices--switch-states", shown);
            Assert.DoesNotContain("design-system-choices--virtual-focus", shown);
            // Left out with `!tv`
            Assert.DoesNotContain("design-system-controls-button--virtual-focus", shown);
            Assert.Equal(shown.Count, shown.Distinct().Count());
            // In each file's source order, as on the web
            Assert.Contains("design-system-controls-button--playground", shown);
            Assert.True(shown.IndexOf("design-system-controls-button--playground") < shown.IndexOf("design-system-controls-button--states-on-solid"));
        }

        [Fact]
        public void OpensTheStoryNamedInTheConfig()
        {
            _host.Config["story"] = "design-system-controls-button--states-over-media";
            _host.Start(StorybookBundle.Value, "storybook.js", "main");
            Assert.Equal("design-system-controls-button--states-over-media (full screen)", NextStoryLog(TimeSpan.FromSeconds(10)));
            ShadowNode Label(string text) => _views.Keys().Select(_tree.Find).FirstOrDefault(n => n?.IsText == true && n.Text == text);
            DrainUntil(() => Label("Watch now") != null);
            Assert.Null(Label("Stories"));
            // Over media the stage is the artwork: a gradient behind the buttons
            DrainUntil(() => _views.Keys().Select(_tree.Find).Any(n => n?.Props.ContainsKey("gradients") == true));

            _host.Key("XF86Back");
            DrainUntil(() => Label("Stories") != null);
        }
    }

    static class RecordingViewsExtensions
    {
        public static System.Collections.Generic.IEnumerable<int> Keys(this RecordingViews views) => views.Views.Keys.ToList();
    }
}
