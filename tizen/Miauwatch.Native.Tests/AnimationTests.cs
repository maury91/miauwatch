using System.Collections.Generic;
using System.Linq;
using Miauwatch.Native;
using Xunit;

namespace Miauwatch.Native.Tests
{
    public class AnimationTests
    {
        readonly ManualClock _clock = new ManualClock();
        readonly TestLoop _loop = new TestLoop();
        readonly RecordingViews _views = new RecordingViews();
        readonly RecordingEvents _events = new RecordingEvents();
        readonly ShadowTree _tree;

        public AnimationTests()
        {
            _tree = new ShadowTree(_views, new FixedWidthText(), _loop, _clock, 1920, 1080, _ => { }) { Events = _events };
        }

        static double[] Linear(int frames) => Enumerable.Range(0, frames).Select(i => i / (double)(frames - 1)).ToArray();

        void Mount(string translateX, string opacity = null)
        {
            var props = new Dictionary<string, object> { ["width"] = 10.0, ["height"] = 10.0, ["translateX"] = translateX };
            if (opacity != null) props["opacity"] = opacity;
            _tree.Apply(new List<NativeOp>
            {
                new NativeOp { Kind = 'v', Id = 1, Number = 0 },
                new NativeOp { Kind = 'c', Id = 1, Type = "View", Props = props },
                new NativeOp { Kind = 'a', Id = 0, A = 1 },
            });
        }

        void Animate(int animation, double to, double duration, double[] frames) =>
            _tree.Apply(new List<NativeOp> { new NativeOp { Kind = 't', Id = animation, A = 1, Number = to, Number2 = duration, Frames = frames } });

        [Fact]
        public void AnimatesBoundPropsOnTheFrameClock()
        {
            Mount("@1");
            // 100 ms: 7 samples, every 1/60 s.
            Animate(5, 600, 100, Linear(7));
            Assert.Equal(1, _loop.FrameCallbacks);

            _clock.Now = 50;
            _loop.Frame();
            Assert.Equal(300, _views.Views[1].Frame.X);

            _clock.Now = 120;
            _loop.Frame();
            Assert.Equal(600, _views.Views[1].Frame.X);
            Assert.Equal(0, _loop.FrameCallbacks);
            Assert.Equal(new[] { "ended 5 True 600" }, _events.Log);
        }

        [Fact]
        public void InterpolatesAndClamps()
        {
            Mount("@1|0,1|0,100|clamp", "@1|0,1|1,0|clamp");
            Animate(1, 2, 100, Linear(7));
            _clock.Now = 25;
            _loop.Frame();
            Assert.Equal(50, _views.Views[1].Frame.X);
            Assert.Equal(0.5, _views.Views[1].Opacity, 3);
            _clock.Now = 200;
            _loop.Frame();
            Assert.Equal(100, _views.Views[1].Frame.X);
            Assert.Equal(0, _views.Views[1].Opacity);
        }

        [Fact]
        public void RetargetsFromWhereTheValueIs()
        {
            Mount("@1");
            Animate(1, 100, 100, Linear(7));
            _clock.Now = 50;
            _loop.Frame();
            Animate(2, 0, 100, Linear(7));
            Assert.Equal(new[] { "ended 1 False 50" }, _events.Log);
            _clock.Now = 100;
            _loop.Frame();
            Assert.Equal(25, _views.Views[1].Frame.X);
        }

        [Fact]
        public void StopsAndSetsValues()
        {
            Mount("@1");
            Animate(1, 100, 100, Linear(7));
            _clock.Now = 50;
            _loop.Frame();
            _tree.Apply(new List<NativeOp> { new NativeOp { Kind = 'x', Id = 1, Number = 7 } });
            Assert.Equal(new[] { "ended 1 False 50" }, _events.Log);
            Assert.Equal(7, _views.Views[1].Frame.X);
        }

        [Fact]
        public void FadesImagesInNatively()
        {
            _tree.Apply(new List<NativeOp>
            {
                new NativeOp { Kind = 'c', Id = 1, Type = "Image", Props = new Dictionary<string, object> { ["width"] = 10.0, ["height"] = 10.0, ["fadeDuration"] = 100.0 } },
                new NativeOp { Kind = 'a', Id = 0, A = 1 },
            });
            Assert.Equal(1, _views.Views[1].ImageAlpha);
            _tree.FadeInImage(_tree.Find(1));
            _clock.Now = 0;
            _loop.Frame();
            Assert.Equal(0, _views.Views[1].ImageAlpha);
            _clock.Now = 150;
            _loop.Frame();
            Assert.Equal(1, _views.Views[1].ImageAlpha);
            Assert.Empty(_events.Log);
        }
    }
}
