# 함께 들어 있는 남의 것

[LICENSE](LICENSE)(MIT)는 이 저장소에서 직접 만든 것에 적용된다. 아래 것은 각자의 라이선스를 따른다. Apache License 2.0 전문은 [licenses/Apache-2.0.txt](licenses/Apache-2.0.txt).

## 저장소에 든 파일

| 것 | 위치 | 라이선스 | 저작권 |
|---|---|---|---|
| Pretendard 글꼴(APK 에도 들어간다) | `android/designsystem/src/commonMain/composeResources/font` | SIL OFL 1.1 ([전문](android/designsystem/src/commonMain/composeResources/files/licenses/Pretendard-OFL.txt)) | Copyright (c) 2021, Kil Hyung-jin |
| Material Symbols·Material Icons 벡터(APK 에도 들어간다) | `android/designsystem/src/commonMain/composeResources/drawable/ic_*.xml`, 앱의 `res/drawable/ic_*.xml` | Apache 2.0 | Google |
| Gradle Wrapper | `android/gradlew`, `android/gradlew.bat`, `android/gradle/wrapper` | Apache 2.0 | the original authors |
| Silero VAD 모델 | `server/apps/voice/assets/silero_vad.onnx` | MIT | Copyright (c) 2020-present Silero Team |
| Archify 가 만든 그림의 틀과 스크립트 | `docs/diagrams/*.html` | Apache 2.0 | Copyright (c) 2026 tt-a1i (Archify), Copyright (c) 2025 Cocoon AI |
| JetBrains Mono 글꼴 | `docs/diagrams/*.html` 안 | SIL OFL 1.1 (파일 안에 전문) | Copyright 2020 The JetBrains Mono Project Authors |
| Excalifont 글꼴 | `docs/diagrams/*.html` 안 | SIL OFL 1.1 | Copyright 2024 Excalidraw |
| 통화 확인용 소리 `call.wav` | `scripts/staging` | MIT | [Supertonic 3](https://huggingface.co/Supertone/supertonic-3) 로 만든 합성음(만드는 법 `make_call_wav.py`). 모델 라이선스는 만든 소리의 권리를 주장하지 않는다 |
| 가짜 전화 상대의 말 | `deploy/fake-carrier/sounds` | MIT | [Qwen3-TTS](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice)(Apache 2.0) 로 만든 합성음(만드는 법 `deploy/fake-carrier/make_audio.py`) |

## 릴리스에 묶여 나가는 것

### PC 프로그램(`pickle-setup.exe`)

| 것 | 라이선스 | 고지 |
|---|---|---|
| Node.js(`node.exe`) | MIT 외 | 설치 폴더의 `node-LICENSE.txt` |
| Inno Setup(설치·제거 프로그램) | [Inno Setup License](https://jrsoftware.org/files/is/license.txt) | 링크 |
| playwright-core | Apache 2.0 | 설치 폴더의 `app/node_modules/playwright-core` 안 |
| ws, undici(llhttp 포함), iconv-lite, safer-buffer, tldts, qrcode-generator(Copyright (c) 2009 Kazuhiko Arase) | MIT | 아래 |

### 안드로이드 앱(APK)

| 것 | 라이선스 |
|---|---|
| AndroidX·Jetpack Compose, Kotlin·kotlinx, Ktor, OkHttp, ZXing, LiveKit Android SDK, Firebase Android SDK | Apache 2.0 (LiveKit 에 든 WebRTC 는 BSD 3-Clause) |
| Bouncy Castle | [Bouncy Castle License](https://www.bouncycastle.org/licence.html)(MIT 형식) |
| Tink | Apache 2.0 |
| SLF4J API(Ktor 가 끌어온다) | MIT, Copyright (c) 2004-2023 QOS.ch ([고지](#slf4j)) |
| Protocol Buffers(Tink 안에 들어 있다) | BSD 3-Clause, Copyright 2008 Google Inc. ([고지](#bsd-3-clause-고지)) |
| Google Play services(QR 찍기, 키 백업) | 오픈 소스가 아니다. [Android SDK 라이선스 약관](https://developer.android.com/studio/terms) |

### 아이폰 앱

| 것 | 라이선스 | 저작권 |
|---|---|---|
| [OpenSSL](https://www.openssl.org) 3.5 `libcrypto`(정적 링크, 빌드 때 공식 소스를 받는다) | Apache 2.0 | The OpenSSL Project Authors |
| Kotlin·kotlinx | Apache 2.0 | JetBrains 외 |

### 서버 이미지의 npm 패키지

| 것 | 라이선스 | 저작권 |
|---|---|---|
| `@modelcontextprotocol/sdk` | MIT | Copyright (c) 2024 Anthropic, PBC |

### 컨테이너 이미지

따로 받는 이미지(PostgreSQL, Redis, MinIO, Caddy, LiveKit, coturn)는 각 프로젝트의 라이선스를 따른다. 이 저장소가 굽는 두 이미지의 바탕은 [onkernel/kernel-images](https://github.com/onkernel/kernel-images)(Apache 2.0, 안에 neko·Chromium·리눅스 패키지가 각자의 라이선스로 들어 있다)와 [pickle-com/credential-enclave](https://github.com/pickle-com/credential-enclave)(Apache 2.0)다.

vault-node 이미지는 credential-enclave 의 `protocol/src/lib.rs`·`protocol/src/vault.rs`·`enclave/src/vault/release.rs` 를 고치고 `protocol/src/same-service.json` 을 더해 지은 것이다(`deploy/vault-node/same-service.patch`).

`livekit-sip` 이미지(`deploy/livekit-sip`)는 [livekit/sip](https://github.com/livekit/sip) v1.30.0(Apache 2.0, Copyright LiveKit, Inc.)에 [livekit/sip#995](https://github.com/livekit/sip/pull/995) 의 변경(`pkg/sip/outbound.go`·`outbound_test.go`)을 얹어 지은 것이다. 원본의 `LICENSE.txt`·`NOTICE` 와 고친 파일 목록(`CHANGES`)은 이미지의 `/usr/share/doc/livekit-sip/` 에 있다.

풀이기 이미지(`server/Dockerfile` 의 `extractor` 단계)에는 Debian 꾸러미 [poppler](https://poppler.freedesktop.org)(GPL-2.0 또는 GPL-3.0, poppler-data 는 파일마다 다르다), [ImageMagick](https://imagemagick.org/script/license.php)(ImageMagick License), [libheif](https://github.com/strukturag/libheif)(LGPL-3.0)와 그 의존 꾸러미가 들어 있다. 라이선스 전문은 이미지의 `/usr/share/doc/<꾸러미>/copyright` 에 있다. 별도 프로그램으로 실행만 하고 이 저장소 코드에 링크하지 않는다.

문서 만들기가 쓰는 npm 꾸러미는 [docx](https://github.com/dolanmiu/docx) 9.22.0(Copyright (c) 2016 Dolan Miu), [PptxGenJS](https://github.com/gitbrent/PptxGenJS) 4.0.1(Copyright (c) 2015-present Brent Ely), [ExcelJS](https://github.com/exceljs/exceljs) 4.4.0(Copyright (c) 2014-2019 Guyon Roche), [PDFKit](https://github.com/foliojs/pdfkit) 0.21.0(Copyright (c) 2014 Devon Govett)이고 모두 MIT 다. 글꼴 [Noto Sans CJK](https://github.com/notofonts/noto-cjk)(Debian `fonts-noto-cjk`, SIL OFL 1.1, Copyright 2014-2021 Adobe)는 풀이기 이미지에 들어 있고, 만든 PDF 에는 쓴 글자만 담긴다.

### 음성 관문 컨테이너(`voice-gateway/Dockerfile`)

이미지는 올려 두지 않고 쓰는 사람이 짓는다. 지을 때 받아 이미지에 담는 모델:

| 모델 | 라이선스 |
|---|---|
| [whisper small](https://huggingface.co/Systran/faster-whisper-small)(OpenAI, Systran 이 변환) — 바꿔 지으면 [large-v3-turbo](https://huggingface.co/deepdml/faster-whisper-large-v3-turbo-ct2) | MIT |
| [Supertonic 3](https://huggingface.co/Supertone/supertonic-3)(Supertone) | [BigScience OpenRAIL-M](https://huggingface.co/Supertone/supertonic-3/blob/main/LICENSE). 용도 제한이 있고, 만든 소리가 기계가 만든 것임을 알려야 한다. 만든 소리의 권리는 주장하지 않는다 |

faster-whisper·CTranslate2·ONNX Runtime·Supertonic 코드는 MIT, 그 밖의 파이썬 꾸러미는 각자의 라이선스를 따른다.

## BSD 3-Clause 고지

### Protocol Buffers

```
Copyright 2008 Google Inc.  All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

    * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
    * Neither the name of Google Inc. nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## MIT 고지

### ws

```
Copyright (c) 2011 Einar Otto Stangvik <einaros@gmail.com>
Copyright (c) 2013 Arnout Kazemier and contributors
Copyright (c) 2016 Luigi Pinca and contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### undici

```
MIT License

Copyright (c) Matteo Collina and Undici contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### iconv-lite

```
Copyright (c) 2011 Alexander Shtuchkin

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### safer-buffer

```
MIT License

Copyright (c) 2018 Nikita Skovoroda <chalkerx@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### tldts

```
Copyright (c) 2017 Thomas Parisot, 2018 Rémi Berson

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense,
and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
 WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### SLF4J

```
Copyright (c) 2004-2023 QOS.ch
All rights reserved.

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```
