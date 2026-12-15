import 'reflect-metadata';
import { Catch, Module, type ArgumentsHost, type DynamicModule, type INestApplication } from '@nestjs/common';
import { BaseExceptionFilter, NestFactory } from '@nestjs/core';
import { UserError } from '../errors';
import { OwnerService } from '../owner/owner';
import { PaymentsService } from '../payments/payments';
import { AgentController } from './agent.controller';
import { OwnerController } from './owner.controller';
import { PublicController } from './public.controller';

@Catch(UserError)
class UserErrorFilter extends BaseExceptionFilter {
  override catch(error: UserError, host: ArgumentsHost) {
    host.switchToHttp().getResponse().status(error.status).json({ error: error.message });
  }
}

@Module({})
class AppModule {
  static with(owners: OwnerService, payments: PaymentsService): DynamicModule {
    return {
      module: AppModule,
      controllers: [AgentController, OwnerController, PublicController],
      providers: [
        { provide: OwnerService, useValue: owners },
        { provide: PaymentsService, useValue: payments },
      ],
    };
  }
}

export async function createApp(owners: OwnerService, payments: PaymentsService): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.with(owners, payments), {
    rawBody: true,
    logger: ['error', 'warn'],
  });
  app.useGlobalFilters(new UserErrorFilter(app.getHttpAdapter()));
  return app;
}
