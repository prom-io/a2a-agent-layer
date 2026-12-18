import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppMiddlewareModule } from './app.middleware.module';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { throttlerConfigFactory } from './config/throttler.config';
import securityConfig from './config/security.config';
import { LoggingModule } from './common/logging/logging.module';
import { MetricsModule } from './observability/metrics.module';
import { TracingModule } from './observability/tracing.module';
import { AuthModule } from './common/auth/auth.module';
import { JwtAuthGuard } from './common/auth/jwt-auth.guard';
import { ApiKeyGuard } from './common/auth/api-key.guard';
import { RolesGuard } from './common/auth/roles.guard';
import { databaseConfig } from './config/database.config';
import { blockchainConfig } from './config/blockchain.config';
import { reputationConfig } from './config/reputation.config';
import { catalogConfig } from './config/catalog.config';
import { webhooksConfig } from './config/webhooks.config';
import { BlockchainModule } from './common/blockchain/blockchain.module';
import { IdentityModule } from './modules/identity/identity.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { PricingModule } from './modules/pricing/pricing.module';
import { MeteringModule } from './modules/metering/metering.module';
import { ProtocolModule } from './modules/protocol/protocol.module';
import { PolicyModule } from './modules/policy/policy.module';
import { HealthModule } from './modules/health/health.module';
import { ReputationModule } from './modules/reputation/reputation.module';
import { QuotasModule } from './modules/quotas/quotas.module';
import { IdempotencyModule } from './common/idempotency/idempotency.module';
import { DelegationModule } from './modules/delegation/delegation.module';
import { DelegationKeyGuard, DelegationScopeGuard } from './modules/delegation/delegation.guards';

@Module({
  imports: [
    AppMiddlewareModule,
    ConfigModule.forRoot({
      isGlobal: true,
      load: [blockchainConfig, securityConfig, reputationConfig, catalogConfig, webhooksConfig],
    }),
    TypeOrmModule.forRootAsync(databaseConfig),
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: throttlerConfigFactory,
    }),
    LoggingModule,
    MetricsModule,
    TracingModule,
    AuthModule,
    IdempotencyModule,
    BlockchainModule,
    IdentityModule,
    CatalogModule,
    PricingModule,
    MeteringModule,
    ProtocolModule,
    PolicyModule,
    HealthModule,
    ReputationModule,
    QuotasModule,
    DelegationModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: ApiKeyGuard,
    },
    // Before JwtAuthGuard: a request carrying a delegated sub-key is
    // authenticated by it and must not be asked for a bearer token.
    {
      provide: APP_GUARD,
      useExisting: DelegationKeyGuard,
    },
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    // After the role checks: confines sub-keys to their scopes.
    {
      provide: APP_GUARD,
      useExisting: DelegationScopeGuard,
    },
  ],
})
export class AppModule {}
