package app.pickleclone.vault

/**
 * [local] 의 키에 [blocks] 사본을 더한다. 사본 자리는 사용자 id 별이라 다른 계정은 읽지 않고,
 * 종단 간 암호화가 될 때만 클라우드 백업을 켠다(명세 §4).
 */
class BackedUpMasterKeyStore(private val local: MasterKeyStore, private val blocks: BlockStore) : MasterKeyStore {
    /** 이 프로세스에서 사본을 맞춘 사용자. 화면 잠금을 켜고 끈 것은 다음 실행에 반영된다. */
    private val copied = mutableSetOf<String>()

    @Synchronized
    override fun load(userId: String): ByteArray? {
        local.load(userId)?.let {
            if (userId !in copied) copy(userId, it)
            return it
        }
        val restored = blocks.get(entry(userId))?.takeIf { it.size == AccountKeys.MASTER_KEY_BYTES } ?: return null
        local.save(userId, restored)
        return restored
    }

    @Synchronized
    override fun save(userId: String, masterKey: ByteArray) {
        local.save(userId, masterKey)
        copied -= userId
        copy(userId, masterKey)
    }

    @Synchronized
    override fun delete(userId: String) {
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
