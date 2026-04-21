# DentalScan Demo Audit

## UX Observations from Demo Run
- The flow allowed capture as long as the face appeared centered, even when teeth visibility was poor. This can produce low-value images for AI assessment.
- Guardrail/error prompts were too frequent and visually noisy when alignment drifted, which reduced readability of instructions.
- Validation appears biased toward face framing rather than scan-specific quality checks (teeth exposure, mouth openness, target angle completion confidence).

## Product Risks
- False-positive captures (accepted but clinically weak images) can reduce trust in results and increase re-scan rates.
- Constant warning flicker creates cognitive load and may hurt completion on mobile devices.
- If quality checks are not tied to capture gating, users can complete all five steps with unusable data.

## Technical Considerations for Mobile Camera Stability
- Hand tremor, autofocus hunting, and low-light noise cause frame-to-frame variation and unstable guidance states.
- Front camera distortions, wide FOV differences, and varying device resolutions complicate static thresholding.
- Real-time inference and overlay rendering must avoid heavy per-frame work to maintain smooth 30+ FPS on mid-range phones.

## Recommended Direction
- Introduce a centered "Mouth Guide" region and gate capture on a short stability window (for example: quality must be "good" for ~600-900ms).
- Replace rapid-fire error strings with debounced status categories (`align`, `distance`, `teeth_visibility`, `hold_steady`) and a single priority message.
- Add a quality indicator that is calm and interpretable (red/amber/green ring + confidence text).
- Store capture metadata per angle (quality status at capture time) to support debugging and future model iteration.
