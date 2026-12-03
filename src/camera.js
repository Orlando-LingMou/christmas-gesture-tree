import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import simdLoader from '../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url';
import simdBinary from '../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url';
import basicLoader from '../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.js?url';
import basicBinary from '../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.wasm?url';
import { readHand, stabilizePose } from './gestures.js';

const model = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

async function createTracker(forceCpu = false) {
  const simd = await FilesetResolver.isSimdSupported();
  const files = {
    wasmLoaderPath: simd ? simdLoader : basicLoader,
    wasmBinaryPath: simd ? simdBinary : basicBinary
  };
  const commonOptions = {
    runningMode: 'VIDEO',
    numHands: 1,
    minHandDetectionConfidence: .42,
    minHandPresenceConfidence: .40,
    minTrackingConfidence: .42
  };
  if (!forceCpu) {
    try {
      const instance = await HandLandmarker.createFromOptions(files, {
        ...commonOptions,
        baseOptions: { modelAssetPath: model, delegate: 'GPU' }
      });
      return { instance, delegate: 'GPU' };
    } catch {
      // Fall through to CPU delegate when WebGL/GPU delegate is unavailable.
    }
  }
  const instance = await HandLandmarker.createFromOptions(files, {
    ...commonOptions,
    baseOptions: { modelAssetPath: model, delegate: 'CPU' }
  });
  return { instance, delegate: 'CPU' };
}

export function startCamera({ onReady, onHand, onError }) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  const usesVideoFrames = typeof video.requestVideoFrameCallback === 'function';
  const scheduleFrame = usesVideoFrames ? video.requestVideoFrameCallback.bind(video) : requestAnimationFrame;
  const cancelFrame = usesVideoFrames ? video.cancelVideoFrameCallback.bind(video) : cancelAnimationFrame;
  let stream;
  let tracker;
  let trackerDelegate = 'CPU';
  let fallingBackToCpu = false;
  let cancelled = false;
  let frameId;
  let lastFrame = -1;
  let lastTimestamp = -1;
  let wasPinching = false;
  const stabilize = stabilizePose();

  function stop() {
    if (cancelled) return;
    cancelled = true;
    cancelFrame(frameId);
    stream?.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
    tracker?.close();
  }

  function fail(error) {
    if (cancelled) return;
    stop();
    onError(error);
  }

  async function fallbackToCpu(originalError) {
    if (cancelled || fallingBackToCpu) return;
    fallingBackToCpu = true;
    try {
      tracker?.close();
      tracker = undefined;
      const next = await createTracker(true);
      if (cancelled) {
        next.instance.close();
        return;
      }
      tracker = next.instance;
      trackerDelegate = next.delegate;
      fallingBackToCpu = false;
      frameId = scheduleFrame(scan);
    } catch {
      fail(originalError);
    }
  }

  function scan(now) {
    if (cancelled || fallingBackToCpu) return;
    const freshFrame = usesVideoFrames || video.currentTime !== lastFrame;
    if (video.readyState >= 2 && freshFrame && tracker) {
      lastFrame = video.currentTime;
      const timestamp = Math.max(Math.round(now), lastTimestamp + 1);
      lastTimestamp = timestamp;
      try {
        const hand = readHand(tracker.detectForVideo(video, timestamp).landmarks[0], wasPinching);
        wasPinching = hand?.pose === 'pinch';
        onHand(hand, stabilize(hand?.pose ?? 'neutral', hand?.decisive), timestamp);
      } catch (error) {
        if (trackerDelegate === 'GPU') {
          void fallbackToCpu(error);
          return;
        }
        fail(error);
        return;
      }
    }
    frameId = scheduleFrame(scan);
  }

  async function initialize() {
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('请在 HTTPS 网页或 localhost 中开启摄像头。');
      }
      const trackerPromise = createTracker(false);
      const streamPromise = navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: 'user',
          width: { ideal: 320, max: 480 },
          height: { ideal: 240, max: 360 },
          frameRate: { ideal: 30, max: 60 }
        }
      });

      stream = await streamPromise;
      if (cancelled) {
        stream.getTracks().forEach((track) => track.stop());
        void trackerPromise.then((t) => t?.instance?.close()).catch(() => {});
        return;
      }
      for (const track of stream.getVideoTracks()) {
        track.addEventListener('ended', () => fail(new Error('摄像头已断开，请重新开启。')), { once: true });
      }
      video.srcObject = stream;
      const [, loadedTracker] = await Promise.all([video.play(), trackerPromise]);
      tracker = loadedTracker.instance;
      trackerDelegate = loadedTracker.delegate;
      if (cancelled) {
        tracker.close();
        return;
      }
      onReady();
      frameId = scheduleFrame(scan);
    } catch (error) {
      fail(error);
    }
  }

  void initialize();
  return stop;
}
