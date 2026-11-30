# Body tracking spike (stacks#179, Phase 0)

Throwaway. A standalone iPhone app that measures Apple Vision body pose and person segmentation. It has
no Stacks bridge, makes no network requests, and keeps only text: no picture is saved, sent or committed.
This branch is never merged. The build and test steps for the owner are on the issue.

- `Core/`: Foundation-only Swift (joints, angles, outline tracing, run statistics, the text report), tested
  on Linux: `swift test --package-path spikes/179-body-tracking/Core`
- `App/`: the iOS layer. **Not compiled on the host that wrote it** (Linux): only parsed.
- `project.yml`: XcodeGen; the `.xcodeproj` is generated, not committed.

## What the numbers mean

- **Capture/s**: frames the camera delivered, plus frames it dropped and frames Vision failed on, over the
  run's time. After a "gap" drop (discontinuity) Apple says an unknown number of frames is lost.
- **Processed/s**: frames with a Vision result. **Tracked/s**: of those, frames where the pose has at least
  three quarters of its required joints (9 of 12 standing, 5 of 6 seated) at confidence 0.3 or more, and/or
  the outline covers at least 1% of the picture.
- **Latency**: the frame's presentation timestamp to joints and outline in hand, on the session's clock. It is
  not glass to glass: exposure before the timestamp, drawing and any network are outside it.
- **Percentiles** are nearest rank. Camera: 1280x720, at most 30 frames/s, stabilisation and Center Stage off.
- The outline time includes tracing the mask into 64 points.
