import { CatalogRuntime } from './catalog/bootstrap';
import { CatalogConfigService } from './config/config.service';
import { CatalogDatabase } from './db/database';
import { CardImageService } from './services/card-image.service';
import { loadEnv } from './env';
import { createCatalogService } from './service';
import type { ServiceContext } from './service-context';

export function createHost() {
  const env = loadEnv();
  const db = new CatalogDatabase(env.dataDir);
  const config = new CatalogConfigService();

  const context: ServiceContext = {
    env,
    config,
    db,
    catalog: null,
    cardImages: new CardImageService(),
  };

  const runtime = new CatalogRuntime(context, config);

  const service = createCatalogService(context);
  return {
    service,
    env,
    async close() {
      try {
        await runtime.stop();
      } finally {
        db.close();
      }
    },
  };
}
