/*
 * AppModule.kt — V9 FT.3.3 Hilt DI graph.
 *
 * WHAT: The Hilt module that wires concrete implementations to their
 *   interfaces for the app process.
 *
 * WHY: V9 §FT.3.3 mandates a clean DI layer. Centralising the wiring
 *   here means swapping a stub for a real impl is a one-line change.
 *
 * WHERE: Hilt-discovered via the @InstallIn annotation. Loaded once
 *   per app process via WotannApplication's @HiltAndroidApp.
 *
 * HOW: Production builds use the real implementations
 *   (OkHttpRpcClient, EncryptedKeychainManager, JceECDHManager,
 *   NsdManagerNsdDiscovery). Stub variants remain available behind
 *   the Stub*Manager class names for tests that need them.
 */
package com.wotann.android.di

import android.content.Context
import androidx.room.migration.Migration
import androidx.room.Room
import androidx.sqlite.db.SupportSQLiteDatabase
import com.wotann.android.data.db.WotannDatabase
import com.wotann.android.data.discovery.NsdDiscovery
import com.wotann.android.data.discovery.NsdManagerNsdDiscovery
import com.wotann.android.data.network.OkHttpRpcClient
import com.wotann.android.data.network.RpcClient
import com.wotann.android.data.security.ECDHManager
import com.wotann.android.data.security.EncryptedKeychainManager
import com.wotann.android.data.security.JceECDHManager
import com.wotann.android.data.security.KeychainManager
import com.wotann.android.domain.agents.AgentRepository
import com.wotann.android.domain.agents.BridgeAgentRepository
import com.wotann.android.domain.conversations.ConversationRepository
import com.wotann.android.domain.conversations.RoomConversationRepository
import com.wotann.android.domain.offline.OfflineQueue
import com.wotann.android.domain.offline.RoomOfflineQueue
import com.wotann.android.domain.providers.BridgeProviderRepository
import com.wotann.android.domain.providers.ProviderRepository
import com.wotann.android.services.AndroidHealthConnectService
import com.wotann.android.services.AndroidNfcService
import com.wotann.android.services.HealthConnectService
import com.wotann.android.services.NfcService
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

/**
 * Application-wide Hilt module. All bindings @Singleton — one
 * instance per app process.
 */
@Module
@InstallIn(SingletonComponent::class)
object AppModule {

    @Provides
    @Singleton
    fun provideRpcClient(): RpcClient = OkHttpRpcClient()

    @Provides
    @Singleton
    fun provideKeychainManager(
        @ApplicationContext context: Context,
    ): KeychainManager = EncryptedKeychainManager(context)

    @Provides
    @Singleton
    fun provideECDHManager(): ECDHManager = JceECDHManager()

    @Provides
    @Singleton
    fun provideNsdDiscovery(
        @ApplicationContext context: Context,
    ): NsdDiscovery = NsdManagerNsdDiscovery(context)

    @Provides
    @Singleton
    fun provideHealthConnectService(
        @ApplicationContext context: Context,
    ): HealthConnectService = AndroidHealthConnectService(context)

    @Provides
    @Singleton
    fun provideNfcService(): NfcService = AndroidNfcService()

    @Provides
    @Singleton
    fun provideDatabase(
        @ApplicationContext context: Context,
    ): WotannDatabase = Room.databaseBuilder(
        context,
        WotannDatabase::class.java,
        WotannDatabase.DB_NAME,
    )
        // WAL journal mode is the Room default, but call it out for
        // clarity — concurrent reads while a chat message is being
        // written are core to the offline-first UX.
        .addMigrations(MIGRATION_1_2)
        .build()

    @Provides
    fun provideSessionDao(db: WotannDatabase): com.wotann.android.data.db.SessionDao = db.sessionDao()

    @Provides
    fun provideMemoryDao(db: WotannDatabase): com.wotann.android.data.db.MemoryDao = db.memoryDao()

    @Provides
    fun providePairedDeviceDao(
        db: WotannDatabase,
    ): com.wotann.android.data.db.PairedDeviceDao = db.pairedDeviceDao()

    @Provides
    fun provideQueuedCommandDao(
        db: WotannDatabase,
    ): com.wotann.android.data.db.QueuedCommandDao = db.queuedCommandDao()

    @Provides
    @Singleton
    fun provideOfflineQueue(
        dao: com.wotann.android.data.db.QueuedCommandDao,
        rpcClient: RpcClient,
    ): OfflineQueue = RoomOfflineQueue(dao, rpcClient)

    @Provides
    @Singleton
    fun provideConversationRepository(
        sessionDao: com.wotann.android.data.db.SessionDao,
        rpcClient: RpcClient,
        offlineQueue: OfflineQueue,
    ): ConversationRepository = RoomConversationRepository(sessionDao, rpcClient, offlineQueue)

    @Provides
    @Singleton
    fun provideAgentRepository(
        rpcClient: RpcClient,
        offlineQueue: OfflineQueue,
    ): AgentRepository = BridgeAgentRepository(rpcClient, offlineQueue)

    @Provides
    @Singleton
    fun provideProviderRepository(
        rpcClient: RpcClient,
    ): ProviderRepository = BridgeProviderRepository(rpcClient)

    private val MIGRATION_1_2 = object : Migration(1, 2) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS queued_commands (
                    id TEXT NOT NULL PRIMARY KEY,
                    kind TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    enqueued_at INTEGER NOT NULL,
                    attempts INTEGER NOT NULL
                )
                """.trimIndent(),
            )
        }
    }
}
