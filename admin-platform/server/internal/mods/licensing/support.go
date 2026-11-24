package licensing

import (
	"context"
	"encoding/csv"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/LyricTian/gin-admin/v10/pkg/util"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// RecordAccessChange appends an RBAC audit event in the caller's transaction.
func RecordAccessChange(ctx context.Context, db *gorm.DB, ref, action, before, after string) error {
	event := LicenseEvent{ID: newID(), SubjectID: uuid.NewSHA1(uuid.NameSpaceOID, []byte("rbac:"+ref)).String(),
		ObjectRef: ref, Actor: util.FromUserID(ctx), Action: action, Before: before, After: after, RequestID: newID()}
	return util.GetDB(ctx, db).Create(&event).Error
}

type SupportIssue struct {
	ID          string    `gorm:"type:uuid;primaryKey" json:"issue_id"`
	LicenseID   string    `gorm:"type:uuid;index" json:"license_id"`
	TaskID      *string   `gorm:"type:uuid;index" json:"task_id,omitempty"`
	Description string    `gorm:"type:text" json:"description"`
	Category    string    `gorm:"size:30;index" json:"category"`
	State       string    `gorm:"size:20;index" json:"state"`
	Assignee    string    `gorm:"size:64;index" json:"assignee"`
	Revision    int       `json:"revision"`
	CreatedAt   time.Time `gorm:"index" json:"created_at"`
	UpdatedAt   time.Time `gorm:"index" json:"updated_at"`
}

type SupportMessage struct {
	ID        string    `gorm:"type:uuid;primaryKey" json:"message_id"`
	IssueID   string    `gorm:"type:uuid;index" json:"issue_id"`
	Author    string    `gorm:"size:12" json:"author"`
	Body      string    `gorm:"type:text" json:"body"`
	CreatedAt time.Time `json:"created_at"`
}

func (s *Service) createIssue(c *gin.Context) {
	type payload struct {
		Description string `json:"description"`
		Category    string `json:"category"`
		Related     struct {
			TaskID string `json:"task_id"`
		} `json:"related"`
	}
	desktopMutation(s, c, "issue", func(tx *gorm.DB, p principal, input payload) (SupportIssue, error) {
		var item SupportIssue
		if !boundedText(input.Description, 4000) {
			return item, bad("请输入问题描述，最多 4000 字")
		}
		switch input.Category {
		case "license", "quota", "task", "other":
		case "":
			input.Category = "other"
		default:
			return item, bad("工单分类无效")
		}
		item = SupportIssue{ID: newID(), LicenseID: p.card.ID, Description: strings.TrimSpace(input.Description), Category: input.Category, State: "new", Revision: 1}
		if input.Related.TaskID != "" {
			if _, err := loadTask(tx, input.Related.TaskID, p.card.ID, false); err != nil {
				return item, err
			}
			item.TaskID = &input.Related.TaskID
		}
		return item, tx.Create(&item).Error
	})
}

func (s *Service) desktopIssues(c *gin.Context) {
	p, err := s.authenticate(c, s.db.WithContext(c.Request.Context()))
	if err != nil {
		fail(c, err)
		return
	}
	q := s.db.WithContext(c.Request.Context()).Model(&SupportIssue{}).Where("license_id = ?", p.card.ID)
	if state := c.Query("state"); state != "" {
		q = q.Where("state = ?", state)
	}
	adminPage[SupportIssue](c, q, "updated_at DESC, id DESC")
}

type issueDetails struct {
	SupportIssue
	Messages []SupportMessage `json:"messages"`
}

func findIssueDetail(tx *gorm.DB, c *gin.Context) (issueDetails, error) {
	item, err := findRecord[SupportIssue](tx, c)
	if err != nil {
		return issueDetails{}, err
	}
	result := issueDetails{SupportIssue: item}
	err = tx.Session(&gorm.Session{NewDB: true}).Where("issue_id = ?", item.ID).Order("created_at, id").Find(&result.Messages).Error
	return result, err
}

func (s *Service) adminIssue(c *gin.Context) {
	result, err := findIssueDetail(s.db.WithContext(c.Request.Context()), c)
	complete(c, result, err)
}

func (s *Service) desktopIssue(c *gin.Context) {
	var result issueDetails
	err := s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		var err error
		result, err = findIssueDetail(tx.Where("license_id = ?", p.card.ID), c)
		return err
	})
	complete(c, result, err)
}

type issueChange struct {
	stateInput
	Body     string `json:"body"`
	Assignee string `json:"assignee"`
}

func changeIssue(tx *gorm.DB, item SupportIssue, input issueChange, admin bool) (SupportIssue, error) {
	if item.Revision != input.Revision {
		return item, errConflict
	}
	text := strings.TrimSpace(input.Body)
	if !admin && item.State == "closed" && input.Action != "reopen" {
		return item, errConflict
	}
	if admin {
		switch input.Action {
		case "reply", "request_info":
			if item.State == "closed" || !boundedText(text, 4000) {
				return item, bad("请输入有效回复")
			}
			item.State = "waiting_customer"
		case "accept":
			if item.State == "closed" {
				return item, errConflict
			}
			item.State = "in_progress"
		case "close":
			if item.State == "closed" {
				return item, errConflict
			}
			item.State = "closed"
		case "assign":
			if item.State == "closed" || (input.Assignee != "root" && !boundedText(input.Assignee, 64)) {
				return item, bad("请填写有效的处理人")
			}
			item.Assignee = input.Assignee
		default:
			return item, bad("工单操作无效")
		}
	} else {
		if input.Action == "reopen" && item.State != "closed" {
			return item, errConflict
		}
		if !boundedText(text, 4000) {
			return item, bad("请输入补充内容")
		}
		item.State = "waiting_admin"
	}
	if text != "" {
		if !boundedText(text, 4000) {
			return item, bad("消息最多 4000 字")
		}
		author := "desktop"
		if admin {
			author = "support"
		}
		if err := tx.Create(&SupportMessage{ID: newID(), IssueID: item.ID, Author: author, Body: text}).Error; err != nil {
			return item, err
		}
	}
	if err := saveRevision(tx, &item, item.Revision, map[string]any{"state": item.State, "assignee": item.Assignee}); err != nil {
		return item, err
	}
	item.Revision++
	return item, nil
}

func (s *Service) adminChangeIssue(c *gin.Context) {
	adminMutation(s, c, "change_issue", func(tx *gorm.DB, actor string, input issueChange) (SupportIssue, error) {
		item, err := findRecord[SupportIssue](lock(tx), c)
		if err != nil {
			return item, err
		}
		before := item.State
		if !validReason(strings.TrimSpace(input.Reason)) {
			return item, bad("请填写处理原因")
		}
		item, err = changeIssue(tx, item, input, true)
		if err != nil {
			return item, err
		}
		return item, s.audit(c, tx, item.ID, actor, input.Action+"_issue", strings.TrimSpace(input.Reason), before, item.State)
	})
}

func (s *Service) desktopChangeIssue(c *gin.Context) {
	desktopMutation(s, c, "message_issue", func(tx *gorm.DB, p principal, input issueChange) (SupportIssue, error) {
		item, err := findRecord[SupportIssue](lock(tx).Where("license_id = ?", p.card.ID), c)
		if err != nil {
			return item, err
		}
		input.Action = ""
		if c.FullPath() == DesktopPrefix+"/issues/:id/reopenings" {
			input.Action = "reopen"
			input.Body = input.Reason
		}
		return changeIssue(tx, item, input, false)
	})
}

func auditQuery(c *gin.Context, db *gorm.DB) (*gorm.DB, error) {
	query := db.Model(&LicenseEvent{})
	for _, field := range []string{"subject_id", "object_ref", "actor", "action", "after", "request_id"} {
		if value := c.Query(field); value != "" {
			if strings.HasSuffix(field, "_id") && !validID(value) {
				return nil, bad("关联编号无效")
			}
			query = query.Where(field+" = ?", value)
		}
	}
	return dateRange(query, "created_at", c.Query("created_from"), c.Query("created_before"))
}

func (s *Service) listAudit(c *gin.Context) {
	q, err := auditQuery(c, s.db.WithContext(c.Request.Context()))
	if err != nil {
		fail(c, err)
		return
	}
	adminPage[LicenseEvent](c, q, "created_at DESC, id DESC")
}

func (s *Service) exportAudit(c *gin.Context) {
	var output strings.Builder
	err := s.tx(c, func(tx *gorm.DB) error {
		q, err := auditQuery(c, tx)
		if err != nil {
			return err
		}
		var events []LicenseEvent
		if err := q.Order("created_at DESC, id DESC").Limit(2001).Find(&events).Error; err != nil {
			return err
		}
		if len(events) > 2000 {
			return bad("单次最多导出 2000 条，请缩小范围")
		}
		writer := csv.NewWriter(&output)
		writer.UseCRLF = true
		_ = writer.Write([]string{"event_id", "subject_id", "action", "actor", "request_id", "created_at"})
		for _, event := range events {
			_ = writer.Write([]string{event.ID, event.SubjectID, event.Action, event.Actor, event.RequestID, event.CreatedAt.UTC().Format(time.RFC3339)})
		}
		writer.Flush()
		if err := writer.Error(); err != nil {
			return err
		}
		return s.audit(c, tx, requestID(c), util.FromUserID(c.Request.Context()), "export_audit", "记录条数 "+strconv.Itoa(len(events)), "", "exported")
	})
	complete(c, gin.H{"csv": output.String()}, err)
}

func (s *Service) operationResults(c *gin.Context) {
	id, err := pathID(c)
	if err != nil {
		fail(c, err)
		return
	}
	var records []struct {
		Operation string    `json:"operation"`
		CreatedAt time.Time `json:"created_at"`
	}
	err = s.withPrincipal(c, func(tx *gorm.DB, p principal) error {
		return tx.Model(&OperationReceipt{}).Select("operation", "created_at").Where("actor = ? AND key = ?", p.card.ID, id).Find(&records).Error
	})
	if err != nil {
		fail(c, err)
		return
	}
	if len(records) == 0 {
		fail(c, errNotFound)
		return
	}
	respond(c, http.StatusOK, gin.H{"state": "completed", "operations": records})
}
