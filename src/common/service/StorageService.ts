/* export interface LayoutStateType {
  window_size: { width: number; height: number; },

  sidebar_visible: boolean;
  sidebar_size: number;

  paneview: [
    {
      name: string;
      collapsed: boolean[];
      sizeType: (string | null)[];
      size: (number | null)[];
      preferredHeight: (number | null)[];
    }
  ],
} */

/**
 * 'layoutState' 키의 기본값. 처음 실행해 저장된 값이 없을 때 쓴다.
 * 호출하는 쪽에서 값을 고쳐 쓰므로(예: window_size) 매번 새 객체를 만들어 돌려준다.
 */
export function createDefaultLayoutState() {
  return {
    window_size: { width: 800, height: 600 },

    sidebar_active_id: 'activitybar-item.sessions',
    sidebar_visible: true,
    sidebar_size: 240, // SIDEBAR_WIDTH

    settings_toc_size: 160, // 설정 탭 좌측 카테고리 목록 폭
    shortcuts_column_sizes: null as number[] | null, // 단축키 탭 명령/키 바인딩/When 열 폭. null이면 기본 비율

    paneview: [
      { name: 'sessions', collapsed: [ false, false ], sizeType: [ 'fill_parent', null ], size: [ null, 200 ], preferredHeight: [ null, 200 ] },
      { name: 'sample', collapsed: [ false ], sizeType: [ 'fill_parent' ], size: [ null ] }
    ],
  };
}

export type LayoutStateType = ReturnType<typeof createDefaultLayoutState>;

export interface TreeViewStateType {
  focus?: string[];
  selection?: string[];
  expanded: string[];
}

/** 'treeViewState' 키의 기본값. 처음엔 펼쳐진 폴더가 없다. */
export function createDefaultTreeViewState(): TreeViewStateType {
  return { expanded: [] };
}

/**
 * 저장된 JSON 문자열을 읽는다. 값이 없거나(첫 실행) 깨져서 파싱할 수 없으면 기본값을 쓴다.
 */
export async function getStoredJson<T>(storageService: StorageService, key: string, createDefault: () => T): Promise<T> {
  const raw = await storageService.get<string>(key);
  if (raw) {
    try {
      return JSON.parse(raw) as T;
    } catch (e) {
      console.warn(`[StorageService] '${key}' 값을 파싱할 수 없어 기본값을 사용한다.`, e);
    }
  }
  return createDefault();
}

export interface StorageService {
  getall(): Promise<unknown[]>;
  get<T>(key: string, fallbackValue?: T): Promise<T | undefined>;
  set(key: string, value: any): Promise<boolean>;
  delete(key: string): Promise<boolean>;
}