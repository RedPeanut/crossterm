import { MainEvents } from '../../common/ipc';
import { IpcChannel, IpcHandler } from '../IpcChannel';
import { UpdateService } from '../service/UpdateService';

export class UpdateServiceChannel implements IpcChannel {

  readonly handlers: ReadonlyMap<MainEvents, IpcHandler>;

  constructor(private readonly updateService: UpdateService) {
    this.handlers = new Map<MainEvents, IpcHandler>([
      ['update check', () => this.updateService.checkManually()],
    ]);
  }
}
