use anyhow::{ensure, Result};
use libwebp_sys as webp;
use std::{ffi::c_void, mem::MaybeUninit, ptr::NonNull, slice};
use tokio::sync::watch;

unsafe extern "C" fn keep_encoding(_percent: i32, picture: *const webp::WebPPicture) -> i32 {
    // SAFETY: encode installs this hook together with a live receiver. libwebp
    // calls it with that picture only during the synchronous encode.
    let cancel = unsafe { &*(*picture).user_data.cast::<watch::Receiver<bool>>() };
    i32::from(!*cancel.borrow())
}

struct Picture(webp::WebPPicture);
impl Drop for Picture {
    fn drop(&mut self) {
        // SAFETY: the picture was initialized by libwebp and owns its imported pixels.
        unsafe { webp::WebPPictureFree(&mut self.0) }
    }
}

struct Output(webp::WebPMemoryWriter);
impl Drop for Output {
    fn drop(&mut self) {
        // SAFETY: libwebp initialized the writer and owns its output buffer.
        unsafe { webp::WebPMemoryWriterClear(&mut self.0) }
    }
}

struct Mux(NonNull<webp::WebPMux>);
impl Drop for Mux {
    fn drop(&mut self) {
        // SAFETY: the non-null pointer came from libwebp and is deleted once.
        unsafe { webp::WebPMuxDelete(self.0.as_ptr()) }
    }
}

struct MuxOutput(webp::WebPData);
impl Drop for MuxOutput {
    fn drop(&mut self) {
        // SAFETY: the data is empty or holds an allocation from WebPMuxAssemble.
        unsafe { webp::WebPDataClear(&mut self.0) }
    }
}

pub(super) fn encode(
    pixels: &[u8],
    width: u32,
    height: u32,
    alpha: bool,
    icc: Option<&[u8]>,
    cancel: Option<&watch::Receiver<bool>>,
) -> Result<Vec<u8>> {
    ensure!(
        (1..=8192).contains(&width) && (1..=8192).contains(&height),
        "画像の寸法が不正です"
    );
    let stride = width as usize * if alpha { 4 } else { 3 };
    ensure!(
        stride * height as usize == pixels.len(),
        "画像の画素数が不正です"
    );
    // SAFETY: ABI-checked initializers write the structs before use. The
    // checked stride and height bound the entire RGB(A) input to the slice.
    // The writer stays in place until synchronous WebPEncode returns.
    unsafe {
        let mut config = MaybeUninit::uninit();
        ensure!(
            webp::WebPConfigInitInternal(
                config.as_mut_ptr(),
                webp::WebPPreset::WEBP_PRESET_DEFAULT,
                75.0,
                webp::WEBP_ENCODER_ABI_VERSION as i32,
            ) != 0,
            "WebPの設定を初期化できません"
        );
        let mut config = config.assume_init();
        config.lossless = 1;
        config.method = 2;
        config.exact = 1;
        config.thread_level = 0;

        let mut picture = MaybeUninit::uninit();
        ensure!(
            webp::WebPPictureInitInternal(
                picture.as_mut_ptr(),
                webp::WEBP_ENCODER_ABI_VERSION as i32,
            ) != 0,
            "WebPの画像を初期化できません"
        );
        let mut picture = Picture(picture.assume_init());
        picture.0.width = width as i32;
        picture.0.height = height as i32;
        picture.0.use_argb = 1;
        if let Some(cancel) = cancel {
            picture.0.progress_hook = Some(keep_encoding);
            picture.0.user_data = std::ptr::from_ref(cancel).cast_mut().cast();
        }
        let import = if alpha {
            webp::WebPPictureImportRGBA
        } else {
            webp::WebPPictureImportRGB
        };
        ensure!(
            import(&mut picture.0, pixels.as_ptr(), stride as i32) != 0,
            "WebPに画素を取り込めません"
        );

        let mut writer = MaybeUninit::uninit();
        webp::WebPMemoryWriterInit(writer.as_mut_ptr());
        let mut output = Output(writer.assume_init());
        picture.0.writer = Some(webp::WebPMemoryWrite);
        picture.0.custom_ptr = (&mut output.0 as *mut webp::WebPMemoryWriter).cast::<c_void>();
        ensure!(
            webp::WebPEncode(&config, &mut picture.0) != 0
                && !output.0.mem.is_null()
                && output.0.size != 0,
            "WebPに変換できません"
        );
        let bytes = slice::from_raw_parts(output.0.mem, output.0.size);
        match icc {
            Some(profile) => with_profile(bytes, profile),
            None => Ok(bytes.to_vec()),
        }
    }
}

fn with_profile(bytes: &[u8], icc: &[u8]) -> Result<Vec<u8>> {
    let image = webp::WebPData {
        bytes: bytes.as_ptr(),
        size: bytes.len(),
    };
    let profile = webp::WebPData {
        bytes: icc.as_ptr(),
        size: icc.len(),
    };
    // SAFETY: both borrowed inputs stay valid until mux assembly and deletion.
    // The assembled output is owned by libwebp and copied before being freed.
    unsafe {
        let mux = webp::WebPMuxCreateInternal(&image, 0, webp::WebPGetMuxABIVersion());
        let Some(mux) = NonNull::new(mux).map(Mux) else {
            anyhow::bail!("WebPのコンテナを作成できません");
        };
        let ok = webp::WebPMuxError::WEBP_MUX_OK;
        ensure!(
            webp::WebPMuxSetChunk(mux.0.as_ptr(), c"ICCP".as_ptr(), &profile, 0) == ok,
            "WebPに色プロファイルを保存できません"
        );
        let mut output = MuxOutput(webp::WebPData::default());
        ensure!(
            webp::WebPMuxAssemble(mux.0.as_ptr(), &mut output.0) == ok
                && !output.0.bytes.is_null()
                && output.0.size != 0,
            "WebPのコンテナを書き出せません"
        );
        Ok(slice::from_raw_parts(output.0.bytes, output.0.size).to_vec())
    }
}
