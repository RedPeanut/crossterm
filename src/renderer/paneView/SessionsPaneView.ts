import { renderer } from "..";
import { ListPane } from "../pane/ListPane";
import { DetailPane } from "../pane/DetailPane";
import { PaneView } from "../PaneView";

export class SessionsPaneView extends PaneView {
  static ID = 'pane-view.sessions';

  constructor() {
    super({ id: SessionsPaneView.ID });
  }

  override create(parent: HTMLElement): void {
    super.create(parent);
    this.element.classList.add('sessions');

    // const initialValue = renderer.initial_value.paneview.find((v) => v.name == 'sessions');
    const initialValue = renderer.layoutState.paneview.find((v) => v.name == 'sessions');
    enum IDX { LIST, DETAIL };

    const listPane = new ListPane(null, {
      collapsed: initialValue.collapsed[IDX.LIST],
      sizeType: initialValue.sizeType[IDX.LIST],
      size: initialValue.size[IDX.LIST],
      // preferredWidth: initialValue.preferredWidth[IDX.LIST],
      preferredHeight: initialValue.preferredHeight[IDX.LIST],
    });
    listPane.render();
    this.addPane(listPane);

    const detailPane = new DetailPane(null, {
      collapsed: initialValue.collapsed[IDX.DETAIL],
      sizeType: initialValue.sizeType[IDX.DETAIL],
      size: initialValue.size[IDX.DETAIL],
      // preferredWidth: initialValue.preferredWidth[IDX.DETAIL],
      preferredHeight: initialValue.preferredHeight[IDX.DETAIL],
    });
    detailPane.render();
    this.addPane(detailPane);

    listPane.onSelectionChange = (item) => detailPane.setItem(item);
    detailPane.onChange = (item) => listPane.list.saveProperties([item]);
  }
}