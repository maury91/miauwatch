using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using ElmSharp;
using Miauwatch.Native;
using Miauwatch.Native.Paint;

namespace Miauwatch.Tv
{
    /// <summary>
    /// Draws Miauwatch.Native's nodes with Evas objects:
    /// <list type="bullet">
    /// <item>background: a rectangle, or with a radius a 9-slice white rounded-rect image tinted by
    /// the colour;</item>
    /// <item>border: 4 rectangles, or one 9-slice ring;</item>
    /// <item>gradients: rasterized once per spec and size off the main loop, drawn stretched;</item>
    /// <item>experimental_cornerColor: a 9-slice cap in that colour outside the radius, raised over
    /// the children;</item>
    /// <item>overflow hidden (and a mask, and an Image with a radius): an Evas clipper, a rectangle
    /// or a rounded or gradient image;</item>
    /// <item>Text: a Textblock; Image: an Elementary image, downloaded once and faded in natively.</item>
    /// </list>
    /// </summary>
    sealed class EvasViews : IViewFactory
    {
        internal readonly Window Window;
        internal readonly string DataDir;
        internal readonly Action<string> Log;
        internal readonly ImageCache Images;
        internal ShadowTree Tree;

        /// <summary>Objects were created since the last restack (Evas puts new objects on top).</summary>
        public bool WantsRestack { get; internal set; }

        public EvasViews(Window window, string dataDir, Action<string> log)
        {
            Window = window;
            DataDir = dataDir;
            Log = log;
            Images = new ImageCache(dataDir, log);
            Directory.CreateDirectory(Path.Combine(dataDir, "paint"));
        }

        public INodeView Create(ShadowNode node) => new NodeView(this, node);

        // Evas stacks by creation order: after children are added or moved, raise every object in
        // tree order so later siblings (and children) draw above earlier ones; caps go over children.
        public void Restack(ShadowNode root)
        {
            WantsRestack = false;
            foreach (var child in root.Children) RestackNode(child);
        }

        static void RestackNode(ShadowNode node)
        {
            var view = node.View as NodeView;
            view?.RaiseObjects();
            foreach (var child in node.Children) RestackNode(child);
            view?.RaiseCap();
        }

        /// <summary>A white rounded rect (stroke 0), ring (stroke &gt; 0) or cap (stroke -1), 9-sliced.</summary>
        internal EvasImage Rounded(int radius, int stroke)
        {
            var path = Path.Combine(DataDir, "paint", "round-" + radius + "-" + stroke + ".png");
            if (!File.Exists(path))
            {
                var started = Stopwatch.StartNew();
                Gradients.RenderRounded(radius, stroke, path);
                Log("rounded " + radius + "/" + stroke + " made in " + started.Elapsed.TotalMilliseconds.ToString("0") + " ms");
            }
            var image = new EvasImage(Window);
            image.SetFile(path, null);
            image.SetBorder(radius, radius, radius, radius);
            image.IsFilled = true;
            return image;
        }

        /// <summary>A CSS-like mask-image: the gradient's alpha clips. Rendered small, synchronously.</summary>
        internal EvasImage MaskImage(string spec, int width, int height)
        {
            var path = Path.Combine(DataDir, "paint", "mask-" + Hash(spec + "@" + width + "x" + height) + ".png");
            if (!File.Exists(path))
            {
                var started = Stopwatch.StartNew();
                Gradients.Render(spec, width, height, 0.125, path);
                Log("mask " + width + "x" + height + " made in " + started.Elapsed.TotalMilliseconds.ToString("0") + " ms");
            }
            var image = new EvasImage(Window);
            image.SetFile(path, null);
            image.IsFilled = true;
            return image;
        }

        internal string GradientPath(string key) => Path.Combine(DataDir, "paint", "grad-" + Hash(key) + ".png");

        internal static string Hash(string text) => ImageCache.Hash(text);
    }

    sealed class NodeView : INodeView
    {
        readonly EvasViews _views;
        readonly ShadowNode _node;

        EvasObject _fill;
        bool _fillRounded;
        Image _gradient;
        string _drawnGradient, _pendingGradient;
        Rectangle[] _border;
        EvasImage _ring;
        string _drawnRing;
        EvasImage _cap;
        EvasObject _clipper;
        string _clipperKind;
        int _clipCount;
        TextBlock _text;
        Image _image;
        string _drawnUri;
        bool _visible;
        bool _destroyed;

        public NodeView(EvasViews views, ShadowNode node)
        {
            _views = views;
            _node = node;
        }

        Window Window => _views.Window;

        IEnumerable<EvasObject> Objects()
        {
            if (_fill != null) yield return _fill;
            if (_gradient != null) yield return _gradient;
            if (_image != null) yield return _image;
            if (_text != null) yield return _text;
            if (_border != null) foreach (var b in _border) yield return b;
            if (_ring != null) yield return _ring;
        }

        public void RaiseObjects()
        {
            foreach (var o in Objects()) o.RaiseTop();
        }

        public void RaiseCap() => _cap?.RaiseTop();

        bool ClipsChildren => _node.Str("overflow") == "hidden" || _node.Str("mask") != null || (_node.Type == "Image" && _node.Num("borderRadius", 0) > 0);

        // The nearest view at or above this node that clips, with its clipper made.
        static NodeView ClipOwner(ShadowNode node)
        {
            for (var n = node; n != null; n = n.Parent)
            {
                if (!(n.View is NodeView view) || !view.ClipsChildren) continue;
                view.EnsureClipper();
                return view;
            }
            return null;
        }

        void EnsureClipper()
        {
            var mask = _node.Str("mask");
            var radius = (int)Math.Round(_node.Num("borderRadius", 0));
            var w = Math.Max(1, (int)Math.Round(_node.Width));
            var h = Math.Max(1, (int)Math.Round(_node.Height));
            var kind = mask != null ? "mask:" + mask + "@" + w + "x" + h : radius > 0 ? "round:" + radius : "rect";
            if (_clipper != null && kind == _clipperKind) return;
            if (_clipper != null)
            {
                // A different shape (the mask's size changed): clipped objects move to the new one
                // as they are redrawn.
                _clipper.Unrealize();
                _clipCount = 0;
            }
            _clipper = mask != null ? _views.MaskImage(mask, w, h)
                : radius > 0 ? (EvasObject)_views.Rounded(radius, 0)
                : new Rectangle(Window);
            _clipper.Color = Color.White;
            _clipperKind = kind;
            var outer = ClipOwner(_node.Parent);
            if (outer != null) outer.Clip(_clipper);
        }

        void Clip(EvasObject o)
        {
            o.SetClip(_clipper);
            _clipCount++;
            // A clipper with nothing to clip draws itself (white): show it only once used.
            if (_visible) _clipper.Show();
        }

        T Make<T>(T o) where T : EvasObject
        {
            ClipOwner(_node)?.Clip(o);
            _views.WantsRestack = true;
            return o;
        }

        public void Update(ShadowNode node, Frame f, double opacity)
        {
            if (_destroyed) return;
            var visible = opacity > 0 && f.Width > 0 && f.Height > 0 && node.Str("display") != "none";
            _visible = visible;

            if (ClipsChildren)
            {
                EnsureClipper();
                _clipper.Move(f.X, f.Y);
                _clipper.Resize(f.Width, f.Height);
                Show(_clipper, visible && _clipCount > 0);
            }

            DrawBackground(f, opacity, visible);
            DrawGradient(f, opacity, visible);
            DrawBorder(f, opacity, visible);
            DrawCap(f, opacity, visible);

            if (node.IsText) DrawText(f, opacity, visible);
            else if (node.Type == "Image") DrawImage(f, opacity, visible);
        }

        void DrawBackground(Frame f, double opacity, bool visible)
        {
            var color = _node.Str("backgroundColor");
            var radius = (int)Math.Round(_node.Num("borderRadius", 0));
            if (color == null || _node.Type == "Text")
            {
                _fill?.Hide();
                return;
            }
            if (_fill == null || _fillRounded != radius > 0)
            {
                _fill?.Unrealize();
                _fill = Make(radius > 0 ? (EvasObject)_views.Rounded(radius, 0) : new Rectangle(Window));
                _fillRounded = radius > 0;
            }
            _fill.Color = ColorOf(color, opacity);
            Place(_fill, f, visible);
        }

        void DrawBorder(Frame f, double opacity, bool visible)
        {
            var width = (int)Math.Round(_node.Num("borderWidth", 0));
            var color = _node.Str("borderColor");
            var radius = (int)Math.Round(_node.Num("borderRadius", 0));
            if (width <= 0 || color == null)
            {
                if (_border != null) foreach (var r in _border) r.Hide();
                _ring?.Hide();
                return;
            }
            var c = ColorOf(color, opacity);
            if (radius > 0)
            {
                var key = radius + "/" + width;
                if (_ring == null || _drawnRing != key)
                {
                    _ring?.Unrealize();
                    _ring = Make(_views.Rounded(radius, width));
                    _drawnRing = key;
                }
                _ring.Color = c;
                Place(_ring, f, visible);
                if (_border != null) foreach (var r in _border) r.Hide();
                return;
            }
            _ring?.Hide();
            if (_border == null) _border = new[] { Make(new Rectangle(Window)), Make(new Rectangle(Window)), Make(new Rectangle(Window)), Make(new Rectangle(Window)) };
            Place(_border[0], new Frame(f.X, f.Y, f.Width, width), c, visible);
            Place(_border[1], new Frame(f.X, f.Y + f.Height - width, f.Width, width), c, visible);
            Place(_border[2], new Frame(f.X, f.Y, width, f.Height), c, visible);
            Place(_border[3], new Frame(f.X + f.Width - width, f.Y, width, f.Height), c, visible);
        }

        void DrawCap(Frame f, double opacity, bool visible)
        {
            var color = _node.Str("cornerColor");
            var radius = (int)Math.Round(_node.Num("borderRadius", 0));
            if (color == null || radius <= 0)
            {
                _cap?.Hide();
                return;
            }
            if (_cap == null)
            {
                // Clipped by the parent's clipper, not this node's: it paints outside the radius.
                _cap = _views.Rounded(radius, -1);
                ClipOwner(_node.Parent)?.Clip(_cap);
                _views.WantsRestack = true;
            }
            _cap.Color = ColorOf(color, opacity);
            Place(_cap, f, visible);
        }

        // Rasterized off the main loop at half size and cached by spec and size; stretched back.
        void DrawGradient(Frame f, double opacity, bool visible)
        {
            var spec = _node.Str("gradients");
            if (spec == null)
            {
                _gradient?.Hide();
                return;
            }
            if (_gradient == null) _gradient = Make(new Image(Window) { IsFixedAspect = false });
            var image = _gradient;
            image.Move(f.X, f.Y);
            image.Resize(f.Width, f.Height);
            image.Color = new Color(255, 255, 255, (int)Math.Round(255 * opacity));
            var key = spec + "@" + f.Width + "x" + f.Height;
            Show(image, visible && _drawnGradient == key);
            if (_drawnGradient == key || _pendingGradient == key || f.Width <= 0 || f.Height <= 0) return;
            _pendingGradient = key;
            var path = _views.GradientPath(key);
            int w = f.Width, h = f.Height;
            Task.Run(() =>
            {
                var started = Stopwatch.StartNew();
                if (!File.Exists(path)) Gradients.Render(spec, w, h, 0.5, path);
                return started.Elapsed.TotalMilliseconds;
            }).ContinueWith(task =>
            {
                if (task.IsFaulted)
                {
                    _views.Log("gradient failed: " + task.Exception?.GetBaseException().Message);
                    return;
                }
                EcoreMainloop.PostAndWakeUp(async () =>
                {
                    if (_destroyed || _pendingGradient != key) return;
                    if (!await image.LoadAsync(path) || _destroyed) return;
                    _drawnGradient = key;
                    if (task.Result > 50) _views.Log("gradient " + w + "x" + h + " ready in " + task.Result.ToString("0") + " ms");
                    if (_visible) image.Show();
                });
            });
        }

        void DrawText(Frame f, double opacity, bool visible)
        {
            if (_text == null) _text = Make(new TextBlock(Window));
            var color = Scale(_node.Str("color") ?? "#ffffffff", opacity);
            var wrap = _node.TextStyle.NumberOfLines != 1;
            _text.Set(_node.Text, _node.TextStyle, color, wrap);
            Place(_text, f, visible);
        }

        void DrawImage(Frame f, double opacity, bool visible)
        {
            if (_image == null)
            {
                _image = Make(new Image(Window));
                var mode = _node.Str("resizeMode") ?? "cover";
                _image.IsFixedAspect = mode != "stretch";
                _image.CanFillOutside = mode == "cover";
            }
            _image.Move(f.X, f.Y);
            _image.Resize(f.Width, f.Height);
            var uri = _node.Str("uri") ?? "";
            _image.Color = new Color(255, 255, 255, (int)Math.Round(255 * opacity * _node.ImageAlpha));
            Show(_image, visible && _drawnUri == uri);
            if (_drawnUri == uri || uri.Length == 0) return;
            _drawnUri = uri;
            var image = _image;
            _views.Images.Get(uri).ContinueWith(task =>
            {
                if (task.IsFaulted || task.Result == null) return;
                EcoreMainloop.PostAndWakeUp(async () =>
                {
                    // The node may be gone, or showing another image by now.
                    if (_destroyed || _image != image || _node.Str("uri") != uri) return;
                    if (!await image.LoadAsync(task.Result) || _destroyed || _image != image) return;
                    image.Color = new Color(255, 255, 255, 0);
                    _views.Tree.FadeInImage(_node);
                    if (_visible) image.Show();
                });
            });
        }

        public void Destroy()
        {
            _destroyed = true;
            foreach (var o in Objects()) o.Unrealize();
            _cap?.Unrealize();
            _clipper?.Unrealize();
            _fill = _gradient = _image = null;
            _text = null;
            _border = null;
            _ring = _cap = null;
            _clipper = null;
        }

        static void Place(EvasObject o, Frame f, bool visible)
        {
            o.Move(f.X, f.Y);
            o.Resize(f.Width, f.Height);
            Show(o, visible);
        }

        static void Place(Rectangle r, Frame f, Color color, bool visible)
        {
            r.Color = color;
            Place(r, f, visible);
        }

        static void Show(EvasObject o, bool visible)
        {
            if (visible) o.Show();
            else o.Hide();
        }

        // "#rrggbbaa" with the node's opacity applied.
        static Color ColorOf(string hex, double opacity)
        {
            if (hex == null || hex.Length != 9) return Color.Transparent;
            int Channel(int i) => int.Parse(hex.Substring(1 + i * 2, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
            return new Color(Channel(0), Channel(1), Channel(2), (int)Math.Round(Channel(3) * opacity));
        }

        static string Scale(string hex, double opacity)
        {
            if (opacity >= 1 || hex.Length != 9) return hex;
            var alpha = (int)Math.Round(int.Parse(hex.Substring(7, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture) * opacity);
            return hex.Substring(0, 7) + alpha.ToString("x2", CultureInfo.InvariantCulture);
        }
    }
}
