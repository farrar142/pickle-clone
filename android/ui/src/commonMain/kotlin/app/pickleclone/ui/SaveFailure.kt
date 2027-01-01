package app.pickleclone.ui

import app.pickleclone.protocol.ApiResult
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.save_unknown
import org.jetbrains.compose.resources.StringResource

/** 적은 값의 저장이 실패했을 때의 안내. 응답을 못 받았으면 저장됐는지 알 수 없다. */
internal fun saveFailure(result: ApiResult<*>, rejected: StringResource): StringResource =
    if (result is ApiResult.NetworkError) Res.string.save_unknown else rejected
