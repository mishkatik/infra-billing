import { createZodDto } from 'nestjs-zod';
import {
  connectorMetadataSchema,
  createProviderSchema,
  mergeProviderSchema,
  netcupDevicePollResultSchema,
  netcupDevicePollSchema,
  netcupDeviceStartSchema,
  providerCredentialsRevealSchema,
  providerSchema,
  serviceSchema,
  updateProviderSchema,
  yandexDiscoverResultSchema,
  yandexDiscoverSchema,
} from '@infra/shared';
import { z } from 'zod';

export class CreateProviderDto extends createZodDto(createProviderSchema) {}
export class UpdateProviderDto extends createZodDto(updateProviderSchema) {}
export class MergeProviderDto extends createZodDto(mergeProviderSchema) {}
export class NetcupDevicePollDto extends createZodDto(netcupDevicePollSchema) {}
export class YandexDiscoverDto extends createZodDto(yandexDiscoverSchema) {}
export class YandexDiscoverResultDto extends createZodDto(yandexDiscoverResultSchema) {}

export class ProviderDto extends createZodDto(providerSchema) {}
export class ConnectorMetadataDto extends createZodDto(connectorMetadataSchema) {}
export class ProviderWithServicesDto extends createZodDto(
  providerSchema.extend({ services: z.array(serviceSchema) }),
) {}
export class ProviderCredentialsRevealDto extends createZodDto(providerCredentialsRevealSchema) {}
export class NetcupDeviceStartDto extends createZodDto(netcupDeviceStartSchema) {}
export class NetcupDevicePollResultDto extends createZodDto(netcupDevicePollResultSchema) {}
