package app.pickleclone.vault

/**
 * [local] 의 키에 [blocks] 사본을 더한다. 사본 자리는 사용자 id 별이라 다른 계정은 읽지 않고,
 * 종단 간 암호화가 될 때만 클라우드 백업을 켠다(명세 §4).
 * [shared] 면 사본 자리를 같은 계정의 기기들이 함께 쓴다(iCloud Keychain). 이 기기의 옛 키로 남의 새 키를 덮지 않는다.
 */
class BackedUpMasterKeyStore(private val local: MasterKeyStore, private val blocks: BlockStore, private val shared: Boolean = false) : MasterKeyStore {
    private val lock = StoreLock()
    override val synced: Boolean get() = shared
    /** 이 프로세스에서 사본을 맞춘 사용자. 화면 잠금을 켜고 끈 것은 다음 실행에 반영된다. */
    private val copied = mutableSetOf<String>()

    override fun load(userId: String): ByteArray? = lock.run {
        local.load(userId)?.let {
            if (!shared && userId !in copied) copy(userId, it)
            return@run it
        }
        val restored = stored(userId) ?: return@run null
        local.save(userId, restored)
        restored
    }

    override fun holdsOnlyOthers(userId: String): Boolean = local.holdsOnlyOthers(userId)

    override fun syncedCopy(userId: String): ByteArray? = if (shared) lock.run { stored(userId) } else null

    private fun stored(userId: String) = blocks.get(entry(userId))?.takeIf { it.size == AccountKeys.MASTER_KEY_BYTES }

    override fun save(userId: String, masterKey: ByteArray) = lock.run {
        local.save(userId, masterKey)
        copied -= userId
        // 함께 쓰는 사본에는 서버의 키로 확인된 것만 둔다([confirm]).
        if (!shared) copy(userId, masterKey)
    }

    override fun confirm(userId: String): Unit = lock.run {
        if (!shared) return@run
        val mine = local.load(userId) ?: return@run
        val there = runCatching { stored(userId) }.getOrNull()
        if (there == null || !there.contentEquals(mine)) copy(userId, mine)
        there?.fill(0)
        mine.fill(0)
    }

    override fun delete(userId: String): Unit = lock.run {
        // 사본이 남으면 다음 load 가 되살리므로 먼저 지운다.
        blocks.remove(entry(userId))
        local.delete(userId)
        copied -= userId
    }

    /** 사본을 못 두어도 이 기기의 키는 쓸 수 있어야 한다. 다음 load 가 다시 시도한다. */
    private fun copy(userId: String, masterKey: ByteArray) {
        try {
            blocks.put(entry(userId), masterKey, cloud = blocks.isEndToEndEncrypted())
            copied += userId
        } catch (_: Exception) {
        }
    }

    private fun entry(userId: String) = "pickle.vault.v1.master-key.$userId"
}
