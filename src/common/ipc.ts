// renderer to main
export type MainEvents =
  // terminal
  'terminal new'
  | 'terminal write'
  | 'terminal resize'
  | 'terminal close'
  | 'terminal reconnect'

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

  // update
  | 'update check'

  // dialog
  | 'dialog show messagebox'
  | 'dialog show savedialog'
  | 'dialog show opendialog'

  // clipboard
  | 'clipboard read text'
  | 'clipboard write text'

  // all
  | 'get package json'
  | 'read sessions dir'
  | 'get sessions dir'
  | 'write session file'
  | 'open context menu'
  | 'command'
  | 'contextmenu'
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

  // all
  | 'app quit request'
  | 'configuration changed'
  | 'keybindings changed'
  | 'sessions changed'
  | 'execute command'
  | 'contextmenu close'
;

export type Channels = MainEvents | RenderEvents;