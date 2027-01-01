package app.pickleclone

/** 2단계 화면의 한 가지 길(명세 21 §16.25). */
enum class MfaStep { Totp, Sms, Backup, Approval }
