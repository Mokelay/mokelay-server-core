import { type ControllerExecutor } from './shared.js'
import { executeIfController } from './if_controller.js'
import { executeSwitchController } from './switch_controller.js'
import { executeForEachController } from './for_each_controller.js'

export const controllerExecutors: Record<string, ControllerExecutor> = {
  if_controller: executeIfController,
  switch_controller: executeSwitchController,
  for_each_controller: executeForEachController,
}

export type { ControllerExecutor, ControllerExecutorInput } from './shared.js'
