import * as core from "@opentui/core";
import { ctx } from "../lib/context";
import { $activeTab, $focusedPane } from "../lib/store";
import { DatabaseFooter } from "./DatabaseFooter";
import { DataGrid } from "./DataGrid";
import { Flex } from "./Flex";
import { QueryView } from "./QueryView";
import { RowEditor } from "./RowEditor";
import { RowViewer } from "./RowViewer";
import { TableSidebar } from "./TableSidebar";
import { TableTabs } from "./TableTabs";

export class DatabaseScreen {
	private _component: core.BoxRenderable;

	constructor() {
		const grid: DataGrid = DataGrid.make();

		this._component = new core.BoxRenderable(ctx, {
			width: "100%",
			height: "100%",
			flexDirection: "row",
		});

		this._component.add(TableSidebar.make());
		this._component.add(
			Flex.make({
				flexGrow: 1,
				flexShrink: 1,
				width: "auto",
				// Above the row view and editor, so the grid's scrollbar on the line
				// beside it, or on the window's right border, takes its clicks.
				zIndex: 1,
				// A click anywhere in the tabs, rows or query focuses the rows,
				// while a tab shows some.
				onMouseDown: (): void => {
					if ($activeTab.get() !== null) {
						$focusedPane.set("grid");
					}
				},
				components: [
					TableTabs.make(),
					grid,
					QueryView.host(grid),
					DatabaseFooter.make(),
				],
			}),
		);
		// Only one of them holds a sidebar at a time.
		this._component.add(RowViewer.host());
		this._component.add(RowEditor.host());
	}

	public static make(): core.BoxRenderable {
		return new this()._component;
	}
}
