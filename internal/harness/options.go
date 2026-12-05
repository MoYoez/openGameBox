package harness

import (
	"context"
	"fmt"
	"maps"
	"slices"

	"github.com/MoYoez/openGameBox/internal/wire"
	acp "github.com/coder/acp-go-sdk"
)

// configOptions lists the select options authors and the wizard can choose. Modes stay with session/set_mode.
func configOptions(options []acp.SessionConfigOption) []wire.ConfigOption {
	out := []wire.ConfigOption{}
	for _, option := range options {
		o := option.Select
		if o == nil || o.Category != nil && *o.Category == acp.SessionConfigOptionCategoryMode {
			continue
		}
		item := wire.ConfigOption{ID: string(o.Id), Name: o.Name, Current: string(o.CurrentValue), Values: []wire.ConfigValue{}}
		if o.Category != nil {
			item.Category = string(*o.Category)
		}
		add := func(group string, values []acp.SessionConfigSelectOption) {
			for _, v := range values {
				value := wire.ConfigValue{Value: string(v.Value), Name: v.Name, Group: group}
				if v.Description != nil {
					value.Description = *v.Description
				}
				item.Values = append(item.Values, value)
			}
		}
		if o.Options.Ungrouped != nil {
			add("", *o.Options.Ungrouped)
		}
		if o.Options.Grouped != nil {
			for _, g := range *o.Options.Grouped {
				add(g.Name, g.Options)
			}
		}
		out = append(out, item)
	}
	return out
}

// setOptions applies values to the session. The model decides which other values exist, so it goes first.
func setOptions(ctx context.Context, c *acp.ClientSideConnection, session acp.SessionId, current []acp.SessionConfigOption, values map[string]string) ([]acp.SessionConfigOption, error) {
	isModel := func(id string) bool {
		return slices.ContainsFunc(current, func(o acp.SessionConfigOption) bool {
			return o.Select != nil && string(o.Select.Id) == id && o.Select.Category != nil && *o.Select.Category == acp.SessionConfigOptionCategoryModel
		})
	}
	ids := slices.Sorted(maps.Keys(values))
	slices.SortStableFunc(ids, func(a, b string) int {
		switch {
		case isModel(a) && !isModel(b):
			return -1
		case isModel(b) && !isModel(a):
			return 1
		}
		return 0
	})
	for _, id := range ids {
		res, err := c.SetSessionConfigOption(ctx, acp.SetSessionConfigOptionRequest{ValueId: &acp.SetSessionConfigOptionValueId{
			SessionId: session, ConfigId: acp.SessionConfigId(id), Value: acp.SessionConfigValueId(values[id]),
		}})
		if err != nil {
			return nil, fmt.Errorf("ACP session/set_config_option %s=%s: %w", id, values[id], err)
		}
		current = res.ConfigOptions
	}
	return current, nil
}
