# Bundled sounds

`reminder.oga` plays when a reminder fires; `nag.oga` plays on a nag (SPEC §5, FR-12).

Both are our own work, synthesised from sine tones with GStreamer: no recordings, samples or theme sounds went into them.

## License

To the extent possible under law, the DeskReps authors have waived all copyright and related or neighboring rights to `reminder.oga` and `nag.oga` under [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/).

## How they were made

Made with `gst-launch-1.0` 1.24.2 (plugins `audiotestsrc`, `concat`, `audioecho`, `freeverb`, `audiocheblimit`, `vorbisenc`, `oggmux`). Run from the repo root. Each tone lasts a whole number of sine periods, so it ends on a zero crossing without a click; one buffer is 1200 samples, 25 ms at 48 kHz. The Ogg stream serial number is random, so a rebuild sounds the same but is not byte-identical.

`reminder.oga`, about 1.5 s: two notes rising, 660 Hz then 880 Hz, 250 ms each, with a soft echo and reverb tail.

```sh
CAPS='audio/x-raw,format=F32LE,rate=48000,channels=1'
gst-launch-1.0 -q concat name=c \
  ! audioecho delay=120000000 max-delay=120000000 intensity=0.45 feedback=0.4 \
  ! freeverb room-size=0.4 damping=0.6 level=0.2 \
  ! audiocheblimit mode=low-pass cutoff=5000 \
  ! audioconvert ! vorbisenc quality=0.5 ! oggmux ! filesink location=assets/sounds/reminder.oga \
  audiotestsrc wave=sine freq=660 volume=0.4 samplesperbuffer=1200 num-buffers=10 ! $CAPS ! c. \
  audiotestsrc wave=sine freq=880 volume=0.4 samplesperbuffer=1200 num-buffers=10 ! $CAPS ! c. \
  audiotestsrc wave=silence samplesperbuffer=1200 num-buffers=40 ! $CAPS ! c.
```

`nag.oga`, about 1.2 s: three short pips, 1000 Hz, 1000 Hz, 1200 Hz, 125 ms each with 75 ms gaps, with a shorter echo.

```sh
CAPS='audio/x-raw,format=F32LE,rate=48000,channels=1'
gst-launch-1.0 -q concat name=c \
  ! audioecho delay=60000000 max-delay=60000000 intensity=0.3 feedback=0.3 \
  ! freeverb room-size=0.3 damping=0.6 level=0.15 \
  ! audiocheblimit mode=low-pass cutoff=5000 \
  ! audioconvert ! vorbisenc quality=0.5 ! oggmux ! filesink location=assets/sounds/nag.oga \
  audiotestsrc wave=sine freq=1000 volume=0.4 samplesperbuffer=1200 num-buffers=5 ! $CAPS ! c. \
  audiotestsrc wave=silence samplesperbuffer=1200 num-buffers=3 ! $CAPS ! c. \
  audiotestsrc wave=sine freq=1000 volume=0.4 samplesperbuffer=1200 num-buffers=5 ! $CAPS ! c. \
  audiotestsrc wave=silence samplesperbuffer=1200 num-buffers=3 ! $CAPS ! c. \
  audiotestsrc wave=sine freq=1200 volume=0.4 samplesperbuffer=1200 num-buffers=5 ! $CAPS ! c. \
  audiotestsrc wave=silence samplesperbuffer=1200 num-buffers=25 ! $CAPS ! c.
```

Both peak at about −6 dBFS before the configured volume (`sound.volume`) is applied.
