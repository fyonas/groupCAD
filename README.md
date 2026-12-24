# groupCAD

groupCAD is a browser-based CAD interaction prototype for two people sharing one screen and one camera. One person can position a robot chassis while the other brings an intake into the same assembly. Each participant has a named, color-coded pointer.

![The groupCAD workspace with the bracket assembly, modeling toolbar, and controller inspector](docs/workspace.png)

## Try it in a minute

From the repository root, start a local server with Python 3.

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Open [the local demo](http://127.0.0.1:8000/). For a quick mouse-only walkthrough:

1. Choose **Sketch**, then **Top**. Drag to draw three line segments, finishing each drag at a corner. Snap the last segment back to the first endpoint to see the triangle fill.
2. Choose **Done** to see the sketch in the assembly view.
3. Open **Block CAD** and drag a **Chassis** from the parts tray. Drag an **Intake** toward a snap point, release it, then select it to edit its dimensions.

## Try it together

In **Block CAD**, choose **Start** on the camera preview and allow camera access. Each participant raises one open hand into the upper half of the mirror and holds it still until a join card appears. Choose a name and color, then pinch a part to grab it and open your fingers to release it. Both people can move different parts at the same time. The hand tracker downloads its model on first use, so camera gestures require an internet connection.

## Project and implementation

I’m Fyona Shi. I developed groupCAD to explore what people can do together when a CAD workspace gives each person a pointer. My work on the prototype focuses on the interactions between hand tracking and modeling: joining a shared session, keeping drags associated with a participant, snapping sketch endpoints, and assembling editable robotics parts.

- `block-team.js` handles joining, pointer identity during a session, and hand tracking across frames. `blocks.js` handles part placement, snapping, and sizing.
- `gestures.js` maps hand landmarks to sketching and view controls. `profiles.js` recognizes closed loops and builds extrusion previews.
- The squishy controller is simulated with the space bar. Scan-to-CAD reconstruction and printed-sheet recognition use a separate macOS helper from the research prototype. This frontend package supports the sketch and Block CAD walkthroughs on its own.

## Acknowledgments

Hand tracking uses [Google MediaPipe Hand Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker). The scan and sheet views use [Three.js](https://threejs.org/). The physical-object placement interaction builds on my colleagues’ exploration of pointing and speech in [Put That There](https://github.com/more-than-human/puck_grammar_ptt).
