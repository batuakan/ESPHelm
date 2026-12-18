import type { Plugin, ServerAPI } from '@signalk/server-api';
import type { IRouter } from 'express';
import { registerDeviceApi } from './deviceApi.js';
import { registerEditorApi } from './editorApi.js';
import type { PluginHost } from './host.js';
import { PLUGIN_ID, Service, type PluginConfig } from './service.js';

export { versionPath, PLUGIN_ID } from './service.js';

/**
 * signalk-esphelm: stores ESPHelm display layouts, registers devices and serves each device
 * its layout. Editor API under /plugins/esphelm/api (admin), device API under
 * /signalk/v1/api/esphelm (device token), change notification via plugins.esphelm.<id>.version.
 */
export default function esphelmPlugin(app: ServerAPI): Plugin {
  // ServerAPI provides everything PluginHost names; securityStrategy is present at runtime.
  const service = new Service(app as unknown as PluginHost);

  return {
    id: PLUGIN_ID,
    name: 'ESPHelm',
    description: 'Runtime-configurable ESP32 displays: layouts, device registry and delivery',
    schema: () => ({
      type: 'object',
      properties: {
        demoDisplays: {
          type: 'boolean',
          title: 'Show demo displays in the editor',
          description:
            'Displays that exist only in the editor, to try it without an ESPHelm display. Nothing receives their layouts.',
          default: true,
        },
        historyBackfill: {
          type: 'boolean',
          title: "Fill displays' graphs from the server's history",
          description:
            "After a restart a display asks for the recent values of its graphs and history popups from SignalK's History API, so they don't start empty. Needs a history provider plugin.",
          default: true,
        },
        weatherForecast: {
          type: 'boolean',
          title: 'Forecast tiles from the Weather API',
          description:
            "Forecast tiles show the next days from SignalK's Weather API for the vessel's position. Needs a weather provider plugin, such as signalk-virtual-weather-sensors.",
          default: true,
        },
        tides: {
          type: 'boolean',
          title: 'Tide tiles from signalk-tides',
          description:
            "Tide tiles show the tide's curve, the next high and low water from signalk-tides, for the station it picks for the vessel. Needs the signalk-tides plugin.",
          default: true,
        },
      },
    }),
    // A plugin never configured starts with no settings: every setting is on by default.
    start: (config: object) => {
      const c = config as PluginConfig | undefined;
      service.start({
        demoDisplays: c?.demoDisplays !== false,
        historyBackfill: c?.historyBackfill !== false,
        weatherForecast: c?.weatherForecast !== false,
        tides: c?.tides !== false,
      });
    },
    stop: () => service.stop(),
    registerWithRouter: (router) => registerEditorApi(router, service),
    signalKApiRoutes: (router: IRouter) => registerDeviceApi(router, service),
  };
}
