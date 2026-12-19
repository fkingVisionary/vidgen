# syntax=docker/dockerfile:1
# Documentary Engine — production image (API + dashboard + embedded worker).
# Used by Railway (see railway.json) and runnable anywhere Docker runs.

ARG NODE_VERSION=22.22.0
# Build customer installations with --build-arg STUDIO_KIND=customer. Keep private
# files off every stage reachable from that image, including the build cache.
ARG STUDIO_KIND=owner

# ── base ─────────────────────────────────────────────────────────────────────
FROM node:${NODE_VERSION}-bookworm-slim AS base
# openssl: required by Prisma's schema engine (`prisma migrate deploy`). FFmpeg and Chrome's libraries are added
# in the runtime stage (the animated render).
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@10.28.0 \
 && npm cache clean --force
# onnxruntime-node (the local vision models, KI-787) runs on the CPU: its install step would otherwise download the
# CUDA libraries (~270 MB) from NuGet.
ENV CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1 \
    ONNXRUNTIME_NODE_INSTALL=skip
WORKDIR /app

# ── vision: the local vision models (free, run on the CPU), fetched and checked against their sha256 ──────────
# The render job cuts furniture at people's feet out of a set's picture with them (set pieces, KI-787): BiRefNet_lite
# (MIT) for what is in front, Depth Anything V2 Small (Apache-2.0) for how far. A failed download or a wrong sha256
# fails the build. Its own stage, so the download is cached until the script changes.
FROM base AS vision
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/*
COPY scripts/fetch-vision-models.sh scripts/
RUN VISION_MODELS_DIR=/app/models/vision sh scripts/fetch-vision-models.sh

# ── build: install everything, generate the Prisma client, build web + api ──
FROM base AS build-common
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/database/package.json packages/database/
COPY packages/pipeline/package.json packages/pipeline/
COPY packages/providers/package.json packages/providers/
COPY packages/render/package.json packages/render/
COPY modules/animation/package.json modules/animation/
COPY modules/channel/package.json modules/channel/
COPY modules/episode-media/package.json modules/episode-media/
COPY modules/judge/package.json modules/judge/
COPY modules/learning/package.json modules/learning/
COPY modules/research/package.json modules/research/
COPY modules/story/package.json modules/story/
COPY modules/script/package.json modules/script/
COPY modules/storyboard/package.json modules/storyboard/
COPY modules/voice/package.json modules/voice/
COPY modules/writing/package.json modules/writing/
RUN pnpm install --frozen-lockfile
COPY --exclude=brand --exclude=modules/animation/assets . .
RUN pnpm build

FROM build-common AS build-owner
COPY brand/say-what brand/say-what
COPY modules/animation/assets modules/animation/assets

FROM build-common AS build-customer
FROM build-${STUDIO_KIND} AS build

# ── runtime: production dependencies + build output only ─────────────────────
FROM base AS runtime-common
ENV NODE_ENV=production
# The animated render (ANIMATION_RENDER): ffmpeg/ffprobe for the mix, mux and probe check; the shared libraries
# Remotion's Chrome Headless Shell needs (software WebGL, no GPU); DejaVu, the fonts the render styles name, and
# fontconfig (fc-cache) for the fonts bundled with the renderer.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core fontconfig \
      libnss3 libdbus-1-3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libgbm1 libasound2 libxrandr2 libxkbcommon0 \
      libxfixes3 libxcomposite1 libxdamage1 libpango-1.0-0 libcairo2 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/pnpm-lock.yaml /app/pnpm-workspace.yaml /app/package.json ./
COPY --from=build /app/apps/api/package.json apps/api/
COPY --from=build /app/packages/core/package.json packages/core/
COPY --from=build /app/packages/database/package.json packages/database/
COPY --from=build /app/packages/pipeline/package.json packages/pipeline/
COPY --from=build /app/packages/providers/package.json packages/providers/
COPY --from=build /app/packages/render/package.json packages/render/
COPY --from=build /app/modules/animation/package.json modules/animation/
COPY --from=build /app/modules/channel/package.json modules/channel/
COPY --from=build /app/modules/episode-media/package.json modules/episode-media/
COPY --from=build /app/modules/judge/package.json modules/judge/
COPY --from=build /app/modules/learning/package.json modules/learning/
COPY --from=build /app/modules/research/package.json modules/research/
COPY --from=build /app/modules/story/package.json modules/story/
COPY --from=build /app/modules/script/package.json modules/script/
COPY --from=build /app/modules/storyboard/package.json modules/storyboard/
COPY --from=build /app/modules/voice/package.json modules/voice/
COPY --from=build /app/modules/writing/package.json modules/writing/
# Runtime deps of the API and its workspace packages (includes the prisma CLI for migrations).
# onnxruntime-node ships its libraries for every system: only Linux's are kept.
RUN pnpm install --frozen-lockfile --prod --filter "@docengine/api..." \
 && pnpm store prune \
 && rm -rf node_modules/.pnpm/onnxruntime-node@*/node_modules/onnxruntime-node/bin/napi-v6/darwin \
           node_modules/.pnpm/onnxruntime-node@*/node_modules/onnxruntime-node/bin/napi-v6/win32
# The local vision models (see the vision stage), where the API reads them. The build fails if the API cannot open
# both with onnxruntime-node.
COPY --from=vision /app/models/vision models/vision
ENV VISION_MODELS_DIR=/app/models/vision
RUN cd apps/api \
 && node --input-type=module -e "const { InferenceSession } = await import('onnxruntime-node'); for (const m of ['depth-anything-v2-small', 'birefnet-lite']) await (await InferenceSession.create(process.env.VISION_MODELS_DIR + '/' + m + '.onnx')).release();"
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/web/dist apps/web/dist
COPY --from=build /app/packages/database/prisma packages/database/prisma
COPY --from=build /app/packages/database/prisma.config.ts packages/database/
# Remotion bundles the compositions from their TypeScript source at the first render (the API's bundle reaches
# them through @docengine/render/entry): the render package's and core's sources and their tsconfigs.
COPY --from=build /app/tsconfig.base.json ./
COPY --from=build /app/packages/core/src packages/core/src
COPY --from=build /app/packages/core/tsconfig.json packages/core/
COPY --from=build /app/packages/render/src packages/render/src
COPY --from=build /app/packages/render/tsconfig.json packages/render/
# The fonts bundled with the renderer (SIL OFL 1.1, with their licences): the compositions load them from the
# bundle; they are installed system-wide too, so sharp/librsvg text can name them. The build fails, naming the
# family, if fontconfig does not list them, or the DejaVu families the built-in render styles name (the cut-out
# cartoon's and the default style's: fonts-dejavu-core above; they are not bundled).
COPY --from=build /app/packages/render/fonts packages/render/fonts
RUN mkdir -p /usr/local/share/fonts/docengine \
 && cp packages/render/fonts/*.ttf packages/render/fonts/OFL-*.txt packages/render/fonts/README.md /usr/local/share/fonts/docengine/ \
 && fc-cache -f \
 && for family in "Bebas Neue" "Montserrat" "DejaVu Sans" "DejaVu Serif"; do \
      fc-list : family | tr ',' '\n' | grep -qx "$family" || { echo "fontconfig does not list the font family $family" >&2; exit 1; }; \
    done
# The episode's burned-in captions (CAPS-1, SW-041): ffmpeg's subtitles filter (libass; Debian's ffmpeg is built with
# it), and the caption look's static font instance, read through the filter's fontsdir (packages/render/fonts/captions,
# copied above, not installed system-wide). The build fails if either is missing.
RUN ffmpeg -hide_banner -filters 2>/dev/null | grep -q ' subtitles ' || { echo "ffmpeg has no subtitles filter (libass)" >&2; exit 1; } \
 && test -f packages/render/fonts/captions/Montserrat-ExtraBold.ttf
# Chrome Headless Shell, downloaded at build time (never at runtime) into /app/node_modules/.remotion, where
# Remotion looks from the app's working directory (/app); a failed download fails the build. The bundler's webpack
# cache (/app/node_modules/.cache) must be writable by the runtime user.
RUN node --input-type=module -e "const r = await import('/app/packages/render/node_modules/@remotion/renderer/dist/esm/index.mjs'); await r.ensureBrowser();" \
 && test -d /app/node_modules/.remotion \
 && mkdir -p /app/node_modules/.cache \
 && chown node:node /app/node_modules/.cache
COPY scripts/release.sh scripts/

FROM runtime-common AS runtime-owner
ENV STUDIO_KIND=owner
RUN echo owner > .studio-kind
# The approved style anchors the seed imports into the History & Economics library (Animation Engine Revision 2).
COPY --from=build /app/modules/animation/assets modules/animation/assets
# The approved Say What? brand set the seed registers into the channel's library (Stage 3): the mascot's vector master,
# heads, views, poses and talking mouths, and the logo set, SVG only (the fonts are the renderer's, copied below; the
# PNG exports, references, review sheets and build scripts stay out of the image).
COPY --from=build /app/brand/say-what/mascot/mascot_front.svg brand/say-what/mascot/
COPY --from=build /app/brand/say-what/mascot/heads brand/say-what/mascot/heads
COPY --from=build /app/brand/say-what/mascot/views brand/say-what/mascot/views
COPY --from=build /app/brand/say-what/mascot/poses brand/say-what/mascot/poses
COPY --from=build /app/brand/say-what/mascot/mouths/*.svg brand/say-what/mascot/mouths/
COPY --from=build /app/brand/say-what/logo/*.svg brand/say-what/logo/
COPY --from=build /app/brand/say-what/logo/outlined brand/say-what/logo/outlined
# The thumbnails' costumes (SW-035, SAY_WHAT_COSTUME_FILES), which the seed's thumbnails step registers (KI-755).
COPY --from=build /app/brand/say-what/costumes/*.svg brand/say-what/costumes/

FROM runtime-common AS runtime-customer
ENV STUDIO_KIND=customer
RUN test ! -e /app/brand && test ! -e /app/modules/animation/assets && echo customer > .studio-kind

FROM runtime-${STUDIO_KIND} AS runtime
USER node
EXPOSE 3000
# Railway runs `sh scripts/release.sh` (migrations + idempotent seed) as the pre-deploy command.
CMD ["node", "apps/api/dist/server.js"]
