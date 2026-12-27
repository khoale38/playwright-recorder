import { saveVideo } from './videoStore.js';

let recorder = null;
let stream = null;
let chunks = [];

async function startVideo(streamId) {
  if (recorder?.state === 'recording') throw new Error('Video already recording');

  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
  });

  const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) =>
    MediaRecorder.isTypeSupported(t),
  );
  chunks = [];
  recorder = new MediaRecorder(stream, { mimeType });
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.start(1000);
}

async function stopVideo(id) {
  if (!recorder) return 0;
  // Closing the recorded tab ends the stream, which stops the recorder before we ask it to.
  if (recorder.state !== 'inactive') {
    await new Promise((resolve) => {
      recorder.onstop = resolve;
      recorder.stop();
    });
  }
  stream.getTracks().forEach((t) => t.stop());
  const blob = new Blob(chunks, { type: recorder.mimeType || 'video/webm' });
  recorder = null;
  stream = null;
  chunks = [];
  if (blob.size) await saveVideo(id, blob);
  return blob.size;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== 'offscreen') return false;
  const run = msg.type === 'start-video' ? startVideo(msg.streamId).then(() => ({ ok: true })) : stopVideo(msg.id).then((size) => ({ ok: true, size }));
  run.then(sendResponse).catch((err) => sendResponse({ ok: false, error: err.message }));
  return true;
});
