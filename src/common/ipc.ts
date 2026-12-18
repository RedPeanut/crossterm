// renderer to main
export type MainEvents =
  // terminal
  'terminal new'
  | 'terminal write'
  | 'terminal resize'
  | 'terminal close'

  // menu
  // | 'menu get'
  | 'menubar update'

  // window
  | 'window get'
  | 'window fn'

  // process
  | 'process get'

  /* // config (potdb)
  | 'config all'
  | 'config get'
  | 'config set'
  | 'config update' */

  // configuration
  | 'configuration get value'
  | 'configuration update value'
  | 'configuration keys'

  // keybindings (keybindings.json)
  | 'keybindings get'
  | 'keybindings set'

  // storage (sqlite)
  | 'storage getall'
  | 'storage set'
  | 'storage delete'

  // action
  | 'get package json'
  | 'read sessions dir'
  | 'get sessions dir'
  | 'write session file'

  //
  | 'open context menu'
  | 'command'
  | 'contextmenu'

  // file or folder op
  | 'file read'
  | 'file write atomic'
  | 'file move'
  | 'file copy'
  | 'file delete'
  | 'folder create'
  | 'file exists'
  // | 'folder readdir with stat'

  // app
  | 'app quit ready'
  | 'app export'
  | 'app import load'
  | 'app import'

  // dialog
  | 'dialog show messagebox'
  | 'dialog show savedialog'
  | 'dialog show opendialog'

  // clipboard
  | 'clipboard read text'
  | 'clipboard write text'
;

// main to renderer
export type RenderEvents =
  'terminal add'
  | 'terminal data'
  | 'terminal connected'
  | 'terminal error'
  | 'terminal closed'
  // | 'terminal exit'

  // window
  | 'window state changed'

  // app
  | 'app quit request'

  // configuration
  | 'configuration changed'

  // keybindings
  | 'keybindings changed'

  // command (네이티브 메뉴 클릭 -> renderer의 커맨드 실행)
  | 'execute command'

  // 
  | 'contextmenu close'
;

export type Channels = MainEvents | RenderEvents;